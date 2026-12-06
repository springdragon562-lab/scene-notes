import { extension_settings } from "../../../extensions.js";
import * as ST from "../../../../script.js";

const extensionName = "scene-notes";
const extensionFolderPath = `scripts/extensions/third-party/${extensionName}`;

const PROMPT_KEY = "scene_notes_ooc";
const MAX_CHARS = 2000;
const SKIP_TYPES = new Set(["quiet", "impersonate"]);

const defaultNote = { active: false, text: "", mode: "until", count: 3, remaining: 3 };

let selectedId = null;   // selected template in the templates sheet
let editingId = null;    // template being edited (null = new)
let pendingConsume = false;
let lastUse = null;      // text of the last note that was used up (for swipe/regenerate)

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function initSettings() {
    const s = (extension_settings[extensionName] = extension_settings[extensionName] || {});
    if (typeof s.enabled !== "boolean") s.enabled = true;
    s.note = Object.assign({}, defaultNote, s.note || {});
    if (!Array.isArray(s.templates)) s.templates = [];
}

const getSettings = () => extension_settings[extensionName];
const note = () => getSettings().note;
const save = () => ST.saveSettingsDebounced();

function isNoteLive() {
    const s = getSettings();
    return !!(s.enabled && s.note.active && s.note.text.trim().length > 0);
}

function toast(type, msg) {
    try { toastr[type](msg, "Scene Notes"); } catch (e) { /* ignore */ }
}

function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ------------------------------------------------------------------ */
/* Prompt injection (hidden OOC nudge)                                 */
/* ------------------------------------------------------------------ */

function buildOOC(text) {
    return `[OOC: The user has left a scene note for you. Let it quietly guide your next reply, and never mention or acknowledge this note inside the story. Scene note: ${text.trim()}]`;
}

function setPrompt(value) {
    try {
        const role = ST.extension_prompt_roles?.SYSTEM ?? 0;
        const position = ST.extension_prompt_types?.IN_CHAT ?? 1;
        ST.setExtensionPrompt(PROMPT_KEY, value, position, 0, false, role);
    } catch (error) {
        console.error(`[${extensionName}] setExtensionPrompt failed:`, error);
    }
}

function onGenerationStarted(type, params, dryRun) {
    const t = type || "normal";
    pendingConsume = false;

    if (!getSettings().enabled || SKIP_TYPES.has(t)) {
        setPrompt("");
        return;
    }

    if (isNoteLive()) {
        setPrompt(buildOOC(note().text));
        // Only a brand-new reply uses up a note. Swipes/regenerates/continues don't.
        if (!dryRun && t === "normal") pendingConsume = true;
        return;
    }

    // Note already used up: keep nudging swipes / regenerations of that same reply
    if (lastUse && t !== "normal") {
        setPrompt(buildOOC(lastUse));
        return;
    }

    if (!dryRun && t === "normal") lastUse = null;
    setPrompt("");
}

function consumeNote() {
    if (!pendingConsume) return;
    pendingConsume = false;

    const n = note();
    lastUse = n.text;

    if (n.mode === "once") {
        n.active = false;
    } else if (n.mode === "few") {
        n.remaining = Math.max(0, n.remaining - 1);
        if (n.remaining <= 0) n.active = false;
    }

    save();
    setPrompt("");
    refreshUI();
}

function hookEvents() {
    const { eventSource, event_types } = ST;
    if (!eventSource || !event_types) {
        console.error(`[${extensionName}] eventSource not available, notes will not be injected`);
        toast("error", "Could not hook into generation events.");
        return;
    }
    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    if (event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, consumeNote);
    eventSource.on(event_types.MESSAGE_RECEIVED, consumeNote);
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, () => { pendingConsume = false; });
    }
    eventSource.on(event_types.CHAT_CHANGED, () => {
        pendingConsume = false;
        lastUse = null;
        setPrompt("");
    });
}

/* ------------------------------------------------------------------ */
/* UI markup                                                           */
/* ------------------------------------------------------------------ */

function buildUI() {
    const html = `
    <div id="sn_overlay" class="sn-overlay">
        <div class="sn-sheet">
            <div class="sn-handle" id="sn_handle"></div>
            <div class="sn-head">
                <h2>Scene notes</h2>
                <div class="sn-switch-wrap">
                    <span id="sn_state" class="sn-state">Off</span>
                    <label class="sn-switch" title="Turn the note on or off">
                        <input type="checkbox" id="sn_active" />
                        <span class="sn-slider"></span>
                    </label>
                </div>
            </div>
            <p class="sn-sub">Guides the story. Hidden from the chat.</p>

            <div class="sn-ta-wrap">
                <textarea id="sn_text" maxlength="${MAX_CHARS}" placeholder="Have them talk more. Slow the pacing down and keep the focus on the characters…"></textarea>
                <button type="button" id="sn_bulb" class="sn-bulb" title="Templates"><i class="fa-solid fa-lightbulb"></i></button>
            </div>

            <div class="sn-label">Apply to</div>
            <select id="sn_mode">
                <option value="once">Next reply only</option>
                <option value="few">Next few replies</option>
                <option value="until">Until switched off</option>
            </select>

            <div id="sn_count_row" class="sn-count-row sn-hidden">
                <span>Number of replies</span>
                <div class="sn-stepper">
                    <button type="button" id="sn_minus">−</button>
                    <input type="number" id="sn_count" min="1" max="50" inputmode="numeric" />
                    <button type="button" id="sn_plus">+</button>
                </div>
            </div>

            <div class="sn-status" id="sn_status"></div>
            <button type="button" class="sn-btn sn-big" id="sn_close">Close</button>
        </div>
    </div>

    <div id="sn_tpl_overlay" class="sn-overlay sn-overlay-2">
        <div class="sn-sheet">
            <div class="sn-handle" id="sn_tpl_handle"></div>
            <div class="sn-head sn-head-inline">
                <h2>Scene note templates</h2>
                <span class="sn-sep">·</span>
                <span class="sn-sub-inline">Your own notes, saved across chats</span>
            </div>
            <div class="sn-tpl-actions">
                <button type="button" class="sn-pill sn-pill-main" id="sn_new_tpl"><i class="fa-solid fa-plus"></i> New template</button>
                <button type="button" class="sn-pill" id="sn_save_current"><i class="fa-solid fa-floppy-disk"></i> Save current note</button>
            </div>
            <div class="sn-tpl-box">
                <div class="sn-search">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <input type="text" id="sn_search" placeholder="Search templates…" />
                </div>
                <div class="sn-tpl-list" id="sn_tpl_list"></div>
            </div>
            <p class="sn-hint">Pick one. It replaces the current note.</p>
            <div class="sn-footer-btns">
                <button type="button" class="sn-btn sn-big sn-use" id="sn_use_tpl"><i class="fa-solid fa-check"></i> Use template</button>
                <button type="button" class="sn-btn sn-big" id="sn_tpl_close">Close</button>
            </div>
        </div>
    </div>

    <div id="sn_edit_overlay" class="sn-overlay sn-overlay-3">
        <div class="sn-sheet">
            <div class="sn-handle" id="sn_edit_handle"></div>
            <div class="sn-head"><h2 id="sn_edit_title">New template</h2></div>
            <div class="sn-label">Name</div>
            <input type="text" id="sn_edit_name" class="sn-input" maxlength="60" placeholder="e.g. Slow burn" />
            <div class="sn-label">Note</div>
            <textarea id="sn_edit_text" class="sn-edit-ta" maxlength="${MAX_CHARS}" placeholder="What should the AI keep in mind?"></textarea>
            <div class="sn-status" id="sn_edit_count"></div>
            <div class="sn-footer-btns">
                <button type="button" class="sn-btn sn-big sn-use" id="sn_edit_save"><i class="fa-solid fa-check"></i> Save</button>
                <button type="button" class="sn-btn sn-big" id="sn_edit_cancel">Cancel</button>
            </div>
        </div>
    </div>`;
    $("body").append(html);
}

/* ------------------------------------------------------------------ */
/* UI state                                                            */
/* ------------------------------------------------------------------ */

function statusText() {
    const n = note();
    let label;
    if (n.mode === "once") {
        label = "Next reply only";
    } else if (n.mode === "few") {
        label = n.count === 1 ? "Next reply" : `Next ${n.count} replies`;
        if (isNoteLive()) label += ` · ${n.remaining} left`;
    } else {
        label = "Until switched off";
    }
    return `${label} · ${n.text.length.toLocaleString("en-US")} / ${MAX_CHARS.toLocaleString("en-US")}`;
}

function refreshUI() {
    const s = getSettings();
    const n = s.note;
    const live = isNoteLive();

    if ($("#sn_text").val() !== n.text) $("#sn_text").val(n.text);
    $("#sn_mode").val(n.mode);
    if (String($("#sn_count").val()) !== String(n.count)) $("#sn_count").val(n.count);
    $("#sn_count_row").toggleClass("sn-hidden", n.mode !== "few");
    $("#sn_active").prop("checked", live);
    $("#sn_state").text(live ? "On" : "Off").toggleClass("sn-state-on", live);
    $("#sn_status").text(statusText());

    $("#option_scene_notes").toggleClass("sn-hidden", !s.enabled);
    $("#option_scene_notes .sn-menu-icon").toggleClass("sn-on", live);

    $("#sn_save_current").prop("disabled", !n.text.trim());
}

function openOverlay(sel) { $(sel).addClass("sn-open"); }
function closeOverlay(sel) { $(sel).removeClass("sn-open"); }

function openPanel() {
    refreshUI();
    openOverlay("#sn_overlay");
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

function renderTemplates() {
    const q = String($("#sn_search").val() || "").trim().toLowerCase();
    const all = getSettings().templates;
    const list = $("#sn_tpl_list").empty();
    const shown = all.filter(t => !q || t.name.toLowerCase().includes(q) || t.text.toLowerCase().includes(q));

    if (!shown.length) {
        list.append($("<div class='sn-empty'>").text(
            all.length ? "No templates match your search." : "No templates yet. Tap “New template” to make one."
        ));
    }

    shown.forEach(t => {
        const row = $("<div class='sn-tpl-row'>").attr("data-id", t.id).toggleClass("sn-selected", t.id === selectedId);
        row.append($("<div class='sn-tpl-ico'><i class='fa-solid fa-lightbulb'></i></div>"));
        row.append(
            $("<div class='sn-tpl-body'>").append(
                $("<div class='sn-tpl-name'>").text(t.name),
                $("<div class='sn-tpl-prev'>").text(t.text.replace(/\s+/g, " "))
            )
        );
        row.append(
            $("<div class='sn-tpl-btns'>").append(
                $("<button type='button' class='sn-circle sn-tpl-edit' title='Edit'><i class='fa-solid fa-pen'></i></button>"),
                $("<button type='button' class='sn-circle sn-tpl-del' title='Delete'><i class='fa-solid fa-trash'></i></button>")
            )
        );
        list.append(row);
    });

    const valid = !!selectedId && all.some(t => t.id === selectedId);
    $("#sn_use_tpl").prop("disabled", !valid);
    $("#sn_save_current").prop("disabled", !note().text.trim());
}

function openTemplates() {
    selectedId = null;
    $("#sn_search").val("");
    renderTemplates();
    openOverlay("#sn_tpl_overlay");
}

function updateEditCount() {
    const len = String($("#sn_edit_text").val() || "").length;
    $("#sn_edit_count").text(`${len.toLocaleString("en-US")} / ${MAX_CHARS.toLocaleString("en-US")}`);
}

function openEditor(tpl, prefillText) {
    editingId = tpl ? tpl.id : null;
    $("#sn_edit_title").text(tpl ? "Edit template" : "New template");
    $("#sn_edit_name").val(tpl ? tpl.name : "");
    $("#sn_edit_text").val(tpl ? tpl.text : (prefillText || ""));
    updateEditCount();
    openOverlay("#sn_edit_overlay");
}

function saveEditor() {
    const name = String($("#sn_edit_name").val() || "").trim() || "Untitled";
    const text = String($("#sn_edit_text").val() || "").trim();
    if (!text) {
        toast("warning", "Write a note first.");
        return;
    }
    const templates = getSettings().templates;
    if (editingId) {
        const t = templates.find(x => x.id === editingId);
        if (t) { t.name = name; t.text = text; }
    } else {
        const id = uid();
        templates.unshift({ id, name, text });
        selectedId = id;
    }
    save();
    closeOverlay("#sn_edit_overlay");
    renderTemplates();
    toast("success", "Template saved");
}

function useSelectedTemplate() {
    const t = getSettings().templates.find(x => x.id === selectedId);
    if (!t) return;
    const n = note();
    n.text = t.text;
    n.active = true;
    n.remaining = n.count;
    save();
    refreshUI();
    closeOverlay("#sn_tpl_overlay");
    toast("success", `Applied “${t.name}”`);
}

/* ------------------------------------------------------------------ */
/* Event binding                                                       */
/* ------------------------------------------------------------------ */

function setCount(value) {
    let v = parseInt(value, 10);
    if (Number.isNaN(v)) v = 1;
    v = Math.min(50, Math.max(1, v));
    const n = note();
    n.count = v;
    n.remaining = v;
    save();
    refreshUI();
}

function bindUI() {
    // Main sheet
    $("#sn_overlay").on("click", e => { if (e.target.id === "sn_overlay") closeOverlay("#sn_overlay"); });
    $("#sn_handle, #sn_close").on("click", () => closeOverlay("#sn_overlay"));

    $("#sn_text").on("input", function () {
        const n = note();
        n.text = String($(this).val());
        if (n.text.trim()) {
            if (!n.active) { n.active = true; n.remaining = n.count; }
        } else {
            n.active = false;
        }
        save();
        refreshUI();
    });

    $("#sn_active").on("change", function () {
        const n = note();
        if (this.checked) {
            if (!n.text.trim()) {
                toast("info", "Write a note first.");
                this.checked = false;
                return;
            }
            n.active = true;
            n.remaining = n.count;
        } else {
            n.active = false;
        }
        save();
        refreshUI();
    });

    $("#sn_mode").on("change", function () {
        const n = note();
        n.mode = String($(this).val());
        n.remaining = n.count;
        save();
        refreshUI();
    });

    $("#sn_minus").on("click", () => setCount(note().count - 1));
    $("#sn_plus").on("click", () => setCount(note().count + 1));
    $("#sn_count").on("change", function () { setCount($(this).val()); });

    $("#sn_bulb").on("click", openTemplates);

    // Templates sheet
    $("#sn_tpl_overlay").on("click", e => { if (e.target.id === "sn_tpl_overlay") closeOverlay("#sn_tpl_overlay"); });
    $("#sn_tpl_handle, #sn_tpl_close").on("click", () => closeOverlay("#sn_tpl_overlay"));
    $("#sn_search").on("input", renderTemplates);
    $("#sn_new_tpl").on("click", () => openEditor(null, ""));
    $("#sn_save_current").on("click", () => {
        const text = note().text.trim();
        if (!text) return;
        openEditor(null, text);
        setTimeout(() => $("#sn_edit_name").trigger("focus"), 80);
    });
    $("#sn_use_tpl").on("click", useSelectedTemplate);

    $("#sn_tpl_list").on("click", ".sn-tpl-row", function () {
        selectedId = String($(this).attr("data-id"));
        renderTemplates();
    });
    $("#sn_tpl_list").on("click", ".sn-tpl-edit", function (e) {
        e.stopPropagation();
        const id = String($(this).closest(".sn-tpl-row").attr("data-id"));
        const t = getSettings().templates.find(x => x.id === id);
        if (t) openEditor(t);
    });
    $("#sn_tpl_list").on("click", ".sn-tpl-del", function (e) {
        e.stopPropagation();
        const id = String($(this).closest(".sn-tpl-row").attr("data-id"));
        const s = getSettings();
        const t = s.templates.find(x => x.id === id);
        if (!t) return;
        if (!window.confirm(`Delete template “${t.name}”?`)) return;
        s.templates = s.templates.filter(x => x.id !== id);
        if (selectedId === id) selectedId = null;
        save();
        renderTemplates();
    });

    // Editor sheet
    $("#sn_edit_overlay").on("click", e => { if (e.target.id === "sn_edit_overlay") closeOverlay("#sn_edit_overlay"); });
    $("#sn_edit_handle, #sn_edit_cancel").on("click", () => closeOverlay("#sn_edit_overlay"));
    $("#sn_edit_text").on("input", updateEditCount);
    $("#sn_edit_save").on("click", saveEditor);

    // Escape closes the top-most sheet
    $(document).on("keydown", e => {
        if (e.key !== "Escape") return;
        if ($("#sn_edit_overlay").hasClass("sn-open")) closeOverlay("#sn_edit_overlay");
        else if ($("#sn_tpl_overlay").hasClass("sn-open")) closeOverlay("#sn_tpl_overlay");
        else if ($("#sn_overlay").hasClass("sn-open")) closeOverlay("#sn_overlay");
    });
}

/* ------------------------------------------------------------------ */
/* ☰ menu item (placed right under Impersonate)                        */
/* ------------------------------------------------------------------ */

function addMenuItem() {
    if ($("#option_scene_notes").length) return;

    const item = $(
        `<a id="option_scene_notes">
            <i class="fa-lg fa-solid fa-bullhorn sn-menu-icon"></i>
            <span>Scene notes</span>
        </a>`
    );

    const anchor = $("#option_impersonate");
    if (anchor.length) {
        anchor.after(item);
    } else if ($("#options .options-content").length) {
        $("#options .options-content").append(item);
        console.warn(`[${extensionName}] #option_impersonate not found, added at the end of the menu`);
    } else {
        $("#options").append(item);
        console.warn(`[${extensionName}] options menu layout not recognised`);
    }

    item.on("click", () => {
        openPanel();
        // Close the ☰ menu if SillyTavern left it open behind our sheet
        setTimeout(() => {
            if ($("#options").is(":visible")) $("#options_button").trigger("click");
        }, 350);
    });
}

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */

jQuery(async () => {
    console.log(`[${extensionName}] Loading...`);

    try {
        initSettings();

        // Settings drawer (optional, the feature still works if this fails)
        try {
            const settingsHtml = await $.get(`${extensionFolderPath}/settings.html`);
            $("#extensions_settings2").append(settingsHtml);
            $("#sn_enabled_checkbox").prop("checked", getSettings().enabled).on("input", function () {
                getSettings().enabled = Boolean($(this).prop("checked"));
                save();
                if (!getSettings().enabled) setPrompt("");
                refreshUI();
                toast("info", getSettings().enabled ? "Enabled" : "Disabled");
            });
        } catch (e) {
            console.warn(`[${extensionName}] Could not load settings.html:`, e);
        }

        buildUI();
        bindUI();
        addMenuItem();
        hookEvents();
        refreshUI();

        console.log(`[${extensionName}] ✅ Loaded successfully`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Failed to load:`, error);
    }
});
