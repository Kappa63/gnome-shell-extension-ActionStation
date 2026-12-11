import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as ShellMountOperation from 'resource:///org/gnome/shell/ui/shellMountOperation.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as RemoteFileUtils from './Utils/RemoteFileUtils.js';
import * as HttpCallUtils from './Utils/HttpCallUtils.js';
import * as ShellUtils from './Utils/ShellUtils.js';
import * as SecretUtils from './Utils/SecretUtils.js';
import { DEFAULT_ICONS, MAIN_ICON } from './Utils/IconUtils.js';
import FileMgmt from './models/FileMgmt.js';
import Commands from './models/Commands.js';
import Order from './models/Order.js';
import APIs from './models/APIs.js';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

export default class ActionStationExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._soupSession = new Soup.Session({ timeout: 30 });
        this._cancellable = new Gio.Cancellable();

        this._addIndicator();

        this._placementChanged = ["changed::panel-box", "changed::panel-index"].map(sig =>
            this._settings.connect(sig, () => this._addIndicator()));
    }

    _addIndicator() {
        this._actionStation?.destroy();

        this._actionStation = new ActionStation({
            settings: this._settings,
            openPreferences: () => this.openPreferences(),
            uuid: this.uuid,
            session: this._soupSession,
            cancellable: this._cancellable,
            clipboard: St.Clipboard.get_default(),
            extensionDir: this.dir
        });
        Main.panel.addToStatusArea(this.uuid, this._actionStation,
            this._settings.get_int("panel-index"), this._settings.get_string("panel-box"));
    }

    disable() {
        this._placementChanged.forEach(id => this._settings.disconnect(id));
        this._placementChanged = null;
        this._settings = null;

        this._cancellable.cancel();
        this._cancellable = null;

        this._soupSession.abort()
        this._soupSession = null;

        this._actionStation.destroy();
        this._actionStation = null;
    }
}

const ActionStation = GObject.registerClass({
    GTypeName: "ActionStation"
}, class ActionStation extends PanelMenu.Button {
    destroy() {
        this._destroyed = true;
        this._stopToggleTimer();
        this._jsonModal?.close();
        this._jsonModal?.destroy();
        this._jsonModal = null;
        if (this._orderChanged) {
            this._ext.settings.disconnect(this._orderChanged);
            this._orderChanged = null;
        }
        if (this._intervalChanged) {
            this._ext.settings.disconnect(this._intervalChanged);
            this._intervalChanged = null;
        }
        if (this._layoutChanged) {
            this._layoutChanged.forEach(id => this._ext.settings.disconnect(id));
            this._layoutChanged = null;
        }
        super.destroy();
    }

    _init(ext) {
        super._init(0.0, "ActionStation");
        this._ext = ext
        this._apiModel = new APIs(this._ext.settings);
        this._fmModel = new FileMgmt(this._ext.settings);
        this._cmdModel = new Commands(this._ext.settings);
        this._orderModel = new Order(this._ext.settings);

        this._toggles = [];
        this._toggleStates = new Map();
        this._toggleItems = new Map();
        this._toggleIcons = new Map();
        this._checking = new Set();
        this._recheck = new Set();
        this._toggleTimer = 0;

        this._panelBox = new St.BoxLayout({ style_class: "panel-status-indicators-box" });
        this._toggleBox = new St.BoxLayout({ style_class: "panel-status-indicators-box", visible: false });
        this._mainIcon = new St.Icon({ style_class: "system-status-icon" });
        this._applyMainIcon();
        this._panelBox.add_child(this._toggleBox);
        this._panelBox.add_child(this._mainIcon);
        this.add_child(this._panelBox);
        this._applyLayout();

        this._layoutChanged = ["changed::indicators-after", "changed::indicator-spacing", "changed::main-icon-spacing"].map(sig =>
            this._ext.settings.connect(sig, () => this._applyLayout()));
        this._layoutChanged.push(this._ext.settings.connect("changed::main-icon", () => this._applyMainIcon()));

        this._orderChanged = this._ext.settings.connect("changed::order", () => {
            this._buildMenu();
        });

        this._intervalChanged = this._ext.settings.connect("changed::toggle-interval", () => {
            this._startToggleTimer();
        });

        this.menu.connectObject("open-state-changed", (_menu, open) => {
            if (open)
                this._refreshToggles(false);
        }, this);

        this._buildMenu();
    }

    _buildMenu() {
        this.menu.removeAll();
        this._order = this._orderModel.getAll();

        this._toggles = [];
        this._toggleItems.clear();
        this._toggleIcons.forEach(icon => icon.destroy());
        this._toggleIcons.clear();
        this._updateToggleBox();

        const labelPopupList = new PopupMenu.PopupMenuSection();
        const scrollView = new St.ScrollView({
            overlay_scrollbars: true,
            style_class: "status-area-scroll"
        });

        const vbox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: "status-area-box"
        });
        scrollView.set_child(vbox);

        for (let o of this._order) {
            if (o.type === "API") {
                let a = this._apiModel.get(o.id);
                if (a)
                    vbox.add_child(this._buildApiPopup(a));
            } else if (o.type === "CMD") {
                let c = this._cmdModel.get(o.id);
                if (c?.statusCommand)
                    vbox.add_child(this._buildTogglePopup(c));
                else if (c)
                    vbox.add_child(this._buildCmdPopup(c));
            } else if (o.type === "FILE") {
                let f = this._fmModel.get(o.id)
                if (f)
                    vbox.add_child(this._buildFmPopup(f));
            }
        }

        labelPopupList.actor.add_child(scrollView);
        this.menu.addMenuItem(labelPopupList);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this.menu.addAction(_("Preferences"),
            () => this._ext.openPreferences());

        this._updateToggleBox();
        this._startToggleTimer();
        this._refreshToggles(true);
    }

    _applyMainIcon() {
        const name = this._ext.settings.get_string("main-icon");
        const logo = Gio.icon_new_for_string(this._ext.extensionDir.get_child("icons").get_child(`${MAIN_ICON}.svg`).get_path());
        this._mainIcon.fallback_gicon = logo;
        if (name)
            this._mainIcon.icon_name = name;
        else
            this._mainIcon.gicon = logo;
    }

    _applyLayout() {
        const settings = this._ext.settings;
        if (settings.get_boolean("indicators-after"))
            this._panelBox.set_child_above_sibling(this._toggleBox, this._mainIcon);
        else
            this._panelBox.set_child_below_sibling(this._toggleBox, this._mainIcon);

        this._toggleBox.style = `spacing: ${settings.get_int("indicator-spacing")}px;`;
        this._panelBox.style = `spacing: ${settings.get_int("main-icon-spacing")}px;`;
    }

    _updateToggleBox() {
        this._toggleBox.visible = [...this._toggleIcons.values()].some(icon => icon.visible);
    }

    _actionIcon(action, type, styleClass) {
        return new St.Icon({
            icon_name: action.icon || DEFAULT_ICONS[type],
            fallback_icon_name: DEFAULT_ICONS[type],
            style_class: styleClass
        });
    }

    _buildTogglePopup(c) {
        this._toggles.push(c);

        const state = this._toggleStates.get(c.id) ?? false;
        const item = new PopupMenu.PopupMenuItem(c.label);
        item.actor.insert_child_at_index(this._actionIcon(c, "CMD", "popup-menu-icon"), 0);

        const check = new St.Icon({
            icon_name: "object-select-symbolic",
            style_class: "popup-menu-icon",
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            visible: state
        });
        item.actor.add_child(check);
        this._toggleItems.set(c.id, { item, check });

        if (c.showInPanel) {
            const icon = this._actionIcon(c, "CMD", "system-status-icon");
            icon.visible = state;
            this._toggleBox.add_child(icon);
            this._toggleIcons.set(c.id, icon);
        }

        item.connectObject("activate", () => {
            (async () => {
                const inTerminal = ShellUtils.needsTerminal(c.command, c.useTerminal);
                if (inTerminal)
                    this.menu.close();
                else
                    item.reactive = false;

                try {
                    await ShellUtils.runCommand(c.command, c.useTerminal, c.workDir, c.preferredTerminal, c.useShell);
                } catch (e) {
                    if (!this._destroyed)
                        Main.notify(_("Error (%s)").format(c.label), e.message);
                }
                if (this._destroyed)
                    return;

                if (!inTerminal && this._toggleItems.get(c.id)?.item === item)
                    item.reactive = true;
                this._refreshToggle(c);
            })();
        }, this);

        return item.actor;
    }

    async _refreshToggle(c) {
        if (this._checking.has(c.id)) {
            this._recheck.add(c.id);
            return;
        }

        this._checking.add(c.id);
        const state = await ShellUtils.checkStatus(c.statusCommand, c.workDir, 5, this._ext.cancellable);
        this._checking.delete(c.id);
        if (this._destroyed)
            return;

        this._toggleStates.set(c.id, state);
        const toggle = this._toggleItems.get(c.id);
        if (toggle)
            toggle.check.visible = state;
        const icon = this._toggleIcons.get(c.id);
        if (icon)
            icon.visible = state;
        this._updateToggleBox();

        if (this._recheck.delete(c.id))
            this._refreshToggle(c);
    }

    _refreshToggles(panelOnly) {
        for (const c of this._toggles) {
            if (!panelOnly || c.showInPanel)
                this._refreshToggle(c);
        }
    }

    _startToggleTimer() {
        this._stopToggleTimer();
        if (!this._toggles.some(c => c.showInPanel))
            return;

        const interval = this._ext.settings.get_int("toggle-interval");
        this._toggleTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            this._refreshToggles(true);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopToggleTimer() {
        if (this._toggleTimer) {
            GLib.source_remove(this._toggleTimer);
            this._toggleTimer = 0;
        }
    }

    _buildApiPopup(a) {
        const item = new PopupMenu.PopupMenuItem(a.label);
        item.actor.insert_child_at_index(this._actionIcon(a, "API", "popup-menu-icon"), 0);

        item.connectObject("activate", () => {
            (async () => {
                this.menu.close();
                try {
                    const auth = await SecretUtils.resolveAuth(a.id, a.auth);
                    const response = await HttpCallUtils.callApi(this._ext.session, a.method, a.server, auth, a.params, a.body, a.headers, this._ext.cancellable);
                    if (this._destroyed)
                        return;
                    const field = HttpCallUtils.extractField(response, a.copyField);
                    this._ext.clipboard.set_text(St.ClipboardType.CLIPBOARD, field.value);
                    if (!field.ok)
                        Main.notify("Action Station", this._fieldWarning(a.label, a.copyField, field.reason));
                    else if (!a.popup)
                        Main.notify("Action Station", a.copyField ? _("%s: %s copied to clipboard").format(a.label, a.copyField) : _("%s: response copied to clipboard").format(a.label));
                    if (a.popup)
                        this._showJsonModal(a, response, field);
                } catch (e) {
                    if (!this._destroyed && !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        Main.notify(_("Error (%s)").format(a.label), e.message);
                }
            })();
        }, this);

        return item.actor;
    }

    _fieldWarning(label, path, reason) {
        if (reason === "notJson")
            return _("%s: response isn't JSON, copied full response").format(label);
        return _("%s: field \"%s\" not found, copied full response").format(label, path);
    }

    _buildFmPopup(f) {
        const item = new PopupMenu.PopupMenuItem(f.label);
        item.actor.insert_child_at_index(this._actionIcon(f, "FILE", "popup-menu-icon"), 0);

        item.connectObject("activate", () => {
            (async () => {
                this.menu.close();
                const operation = new ShellMountOperation.ShellMountOperation({ get_drive: () => null });
                try {
                    await RemoteFileUtils.openRemoteInFiles(f.protocol, f.user, f.server, operation.mountOp,
                        () => Main.notify("Action Station", _("Mounting %s...").format(f.server)));
                } catch (e) {
                    if (!this._destroyed)
                        Main.notify(_("Error (%s)").format(f.label), e.message);
                } finally {
                    operation.close();
                }
            })();
        }, this);

        return item.actor;
    }

    _buildCmdPopup(c) {
        const item = new PopupMenu.PopupMenuItem(c.label);
        item.actor.insert_child_at_index(this._actionIcon(c, "CMD", "popup-menu-icon"), 0);

        item.connectObject("activate", () => {
            (async () => {
                this.menu.close();
                try {
                    const inTerminal = ShellUtils.needsTerminal(c.command, c.useTerminal);
                    if (!inTerminal)
                        Main.notify("Action Station", _("Running: %s").format(c.label));
                    await ShellUtils.runCommand(c.command, c.useTerminal, c.workDir, c.preferredTerminal, c.useShell);
                    if (this._destroyed)
                        return;
                    Main.notify("Action Station", inTerminal ? _("%s opened in terminal.").format(c.label) : _("%s completed.").format(c.label));
                } catch (e) {
                    if (!this._destroyed)
                        Main.notify(_("Error (%s)").format(c.label), e.message);
                }
            })();
        }, this);

        return item.actor;
    }

    _buildCopiedCard(a, field) {
        let title, subtitle, warning = false;
        if (!a.copyField) {
            title = _("Full response");
            subtitle = _("Copied to clipboard");
        } else if (field.ok) {
            title = field.value;
            subtitle = _("%s · copied to clipboard").format(a.copyField);
        } else {
            title = field.reason === "notJson" ? _("Response isn't JSON") : _("\"%s\" not found").format(a.copyField);
            subtitle = _("Full response copied instead");
            warning = true;
        }

        const card = new St.BoxLayout({ style_class: "json-modal-card", x_expand: true });
        if (warning)
            card.add_style_class_name("warning");
        card.add_child(new St.Icon({
            icon_name: warning ? "dialog-warning-symbolic" : "object-select-symbolic",
            style_class: "json-modal-card-icon",
            y_align: Clutter.ActorAlign.CENTER
        }));

        const text = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        const titleLabel = new St.Label({ text: title.split("\n")[0], style_class: "json-modal-card-title" });
        titleLabel.clutter_text.ellipsize = 3;
        text.add_child(titleLabel);
        text.add_child(new St.Label({ text: subtitle, style_class: "json-modal-card-subtitle" }));
        card.add_child(text);

        return card;
    }

    _showJsonModal(a, response, field) {
        this._jsonModal?.close();
        const jsonModal = new ModalDialog.ModalDialog({});
        this._jsonModal = jsonModal;
        jsonModal.connectObject("destroy", () => {
            if (this._jsonModal === jsonModal)
                this._jsonModal = null;
        }, this);
        let prettyJson;
        try {
            prettyJson = JSON.stringify(JSON.parse(response), null, 2);
        } catch (e) {
            prettyJson = response;
        }

        const title = new St.Label({
            text: a.label,
            style_class: "json-modal-title",
            x_expand: true,
        });
        title.clutter_text.ellipsize = 3;

        const jsonLabel = new St.Label({
            text: prettyJson,
            style_class: "json-modal-text",
            reactive: true,
            x_expand: true,
            y_expand: true
        });
        const jsonText = jsonLabel.clutter_text;
        jsonText.set({
            line_wrap: true,
            line_wrap_mode: 2,
            ellipsize: 0,
            reactive: true,
            selectable: true
        });
        jsonLabel.connect_after("style-changed", () => {
            const node = jsonLabel.get_theme_node();
            const fg = node.get_foreground_color();
            const [hasBg, bg] = node.lookup_color("-action-station-selection-bg", false);
            const [hasText, text] = node.lookup_color("-action-station-selection-fg", false);
            const light = fg.red * 0.299 + fg.green * 0.587 + fg.blue * 0.114 > 128;
            const shade = light ? 0 : 255;
            jsonText.selection_color = hasBg ? bg : fg;
            jsonText.selected_text_color = hasText ? text : new Cogl.Color({ red: shade, green: shade, blue: shade, alpha: 255 });
        });

        const vp = new St.Viewport({ x_expand: true, y_expand: true });
        vp.add_child(jsonLabel);

        const scrollView = new St.ScrollView({
            overlay_scrollbars: false,
            style_class: "json-modal-scroll"
        });
        scrollView.set_child(vp);

        const EDGE = 24;
        const STEP = 14;
        let scrollTimer = 0;
        let selAnchor = -1;

        const stopAutoScroll = () => {
            if (scrollTimer) {
                GLib.source_remove(scrollTimer);
                scrollTimer = 0;
            }
            selAnchor = -1;
        };

        const autoScrollTick = () => {
            try {
                const adj = scrollView.vadjustment;
                const [px, py, mods] = global.get_pointer();
                if (!adj || !(mods & Clutter.ModifierType.BUTTON1_MASK)) {
                    scrollTimer = 0;
                    selAnchor = -1;
                    return GLib.SOURCE_REMOVE;
                }

                const [, sy] = scrollView.get_transformed_position();
                const [, sh] = scrollView.get_transformed_size();

                let dir = 0;
                if (py < sy + EDGE) dir = -1;
                else if (py > sy + sh - EDGE) dir = 1;

                if (dir !== 0) {
                    if (selAnchor < 0) {
                        const bound = jsonText.get_selection_bound();
                        selAnchor = bound < 0 ? jsonText.get_cursor_position() : bound;
                    }
                    adj.value = Math.max(adj.lower, Math.min(adj.upper - adj.page_size, adj.value + dir * STEP));
                    const clampedY = Math.max(sy + 2, Math.min(sy + sh - 2, py));
                    const [ok, tx, ty] = jsonText.transform_stage_point(px, clampedY);
                    if (ok)
                        jsonText.set_selection(jsonText.coords_to_position(tx, ty), selAnchor);
                }
                return GLib.SOURCE_CONTINUE;
            } catch (e) {
                logError(e, "Action Station: auto-scroll selection failed");
                scrollTimer = 0;
                selAnchor = -1;
                return GLib.SOURCE_REMOVE;
            }
        };

        scrollView.connectObject("captured-event", (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS) {
                const target = global.stage.get_event_actor(event);
                if (event.get_button() === 1 && !scrollTimer && jsonLabel.contains(target)) {
                    selAnchor = -1;
                    scrollTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, autoScrollTick);
                }
            } else if (type === Clutter.EventType.BUTTON_RELEASE) {
                stopAutoScroll();
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        jsonText.connectObject("destroy", stopAutoScroll, this);

        jsonModal.connectObject("key-press-event", (_actor, event) => {
            const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
            const sym = event.get_key_symbol();
            if (ctrl && (sym === Clutter.KEY_c || sym === Clutter.KEY_C)) {
                const sel = jsonText.get_selection();
                if (sel) {
                    this._ext.clipboard.set_text(St.ClipboardType.CLIPBOARD, sel);
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);

        const messageLayout = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true
        });
        messageLayout.add_child(title);
        messageLayout.add_child(this._buildCopiedCard(a, field));
        messageLayout.add_child(scrollView);

        jsonModal.contentLayout.add_child(messageLayout);
        jsonModal.setButtons([
            {
                label: _("Copy All"),
                action: () => {
                    this._ext.clipboard.set_text(St.ClipboardType.CLIPBOARD, prettyJson);
                    Main.notify("Action Station", _("Response copied to clipboard"));
                }
            },
            {
                label: _("Close"),
                action: () => jsonModal.close(),
                key: Clutter.KEY_Escape
            }
        ]);

        jsonModal.open();
    }

});