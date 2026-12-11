import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import FileMgmt from './models/FileMgmt.js';
import Order from './models/Order.js';
import APIs from './models/APIs.js';
import Commands from './models/Commands.js';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup';
import * as DataIEUtils from './Utils/DataIEUtils.js';
import * as SecretUtils from './Utils/SecretUtils.js';
import * as HttpCallUtils from './Utils/HttpCallUtils.js';
import * as RemoteFileUtils from './Utils/RemoteFileUtils.js';
import * as ShellUtils from './Utils/ShellUtils.js';
import { DEFAULT_ICONS } from './Utils/IconUtils.js';
import { buildIconPicker } from './IconPicker.js';

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const AUTH_TYPES = ["No", "Key", "Basic", "Bearer"];
const PROTOCOLS = ["SFTP", "FTP"];

export const ActionPrefsWidget = GObject.registerClass(
    class ActionPrefsWidget extends Gtk.Box {
        destroy() {
            if (this._signals.length) {
                this._signals.forEach(({ widg, sig }) => widg.disconnect(sig));
                this._signals = [];
            }
            this._session.abort();
            super.destroy();
        }

        _init(extension, window) {
            super._init({
                orientation: Gtk.Orientation.HORIZONTAL,
                width_request: 580,
                hexpand: true,
                vexpand: true,
            });
            this._extension = extension;
            this._window = window;
            this._settings = this._extension.getSettings();
            this._apiModel = new APIs(this._settings);
            this._fmModel = new FileMgmt(this._settings);
            this._cmdModel = new Commands(this._settings);
            this._orderModel = new Order(this._settings);
            this._session = new Soup.Session({ timeout: 30 });
            this._signals = [];
            this._loading = false;

            this.append(this._buildLeftColumn());
            this.append(new Gtk.Separator({ orientation: Gtk.Orientation.VERTICAL }));
            this.append(new Gtk.ScrolledWindow({
                child: this._buildRightColumn(),
                hscrollbar_policy: Gtk.PolicyType.NEVER,
                vexpand: true,
            }));

            this._migrateSecrets();
        }

        async _migrateSecrets() {
            for (const api of this._apiModel.getAll()) {
                try {
                    if (await SecretUtils.extractSecrets(api))
                        this._apiModel.update(api.id, api);
                } catch (e) {
                    logError(e, "Action Station: failed to move secrets to keyring");
                }
            }
        }

        _buildLeftColumn() {
            const leftCol = new Gtk.Box({
                margin_end: 12,
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 6,
                width_request: 240,
            });
            leftCol.append(this._buildLabelsList());
            leftCol.append(this._buildToolbar());

            return leftCol;
        }

        _buildLabelsList() {
            this._listBox = new Gtk.ListBox({ selection_mode: Gtk.SelectionMode.SINGLE });
            this._listBox.add_css_class("navigation-sidebar");

            const labels = this._orderModel.getAll();
            for (const l of labels)
                this._listBox.append(this._buildRow(l));

            this._signals.push({
                widg: this._listBox,
                sig: this._listBox.connect("row-selected", () => this._onSelectionChanged())
            });

            return new Gtk.ScrolledWindow({
                child: this._listBox,
                vexpand: true,
                min_content_height: 300,
                hscrollbar_policy: Gtk.PolicyType.NEVER,
            });
        }

        _buildRow(l) {
            const row = new Gtk.ListBoxRow();
            row.actionId = l.id;
            row.actionType = l.type;

            const box = new Gtk.Box({ spacing: 6 });
            row.lblWidget = new Gtk.Label({ label: l.label, hexpand: true, ellipsize: Pango.EllipsizeMode.END, max_width_chars: 1, xalign: 0 });
            box.append(row.lblWidget);
            box.append(new Gtk.Label({ label: l.type, opacity: 0.7 }));
            row.set_child(box);

            const dragSource = new Gtk.DragSource({ actions: Gdk.DragAction.MOVE });
            dragSource.connect("prepare", () => Gdk.ContentProvider.new_for_value(row.actionId));
            dragSource.connect("drag-begin", (src) => src.set_icon(Gtk.WidgetPaintable.new(row), 0, 0));
            row.add_controller(dragSource);

            const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
            dropTarget.connect("drop", (_t, id) => {
                this._moveLbl(id, row.get_index());
                return true;
            });
            row.add_controller(dropTarget);

            return row;
        }

        _findRow(id) {
            for (let row = this._listBox.get_first_child(); row; row = row.get_next_sibling()) {
                if (row.actionId === id)
                    return row;
            }
            return null;
        }

        _moveLbl(id, toIndex) {
            const order = this._orderModel.getAll();
            const from = order.findIndex(o => o.id === id);
            if (from < 0 || from === toIndex)
                return;

            const [moved] = order.splice(from, 1);
            order.splice(toIndex, 0, moved);
            this._orderModel.setAll(order);

            const row = this._findRow(id);
            this._listBox.remove(row);
            this._listBox.insert(row, toIndex);
            this._listBox.select_row(row);
        }

        _buildToolbar() {
            const toolbar = new Gtk.Box({ spacing: 6 });

            const addBtn = new Gtk.MenuButton({ icon_name: "list-add-symbolic", tooltip_text: _("Add Action") });

            const popover = new Gtk.Popover();
            addBtn.set_popover(popover);

            const vbox = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
            popover.set_child(vbox);

            for (let [option, name] of [["API", _("API")], ["File Transfer", _("File Transfer")], ["Local Command", _("Local Command")]]) {
                const item = new Gtk.Button({ label: name });
                item.connect("clicked", () => {
                    let row;
                    if (option === "API") row = this._apiAdd();
                    else if (option === "File Transfer") row = this._fileTransferAdd();
                    else if (option === "Local Command") row = this._commandAdd();
                    popover.popdown();
                    this._listBox.select_row(row);
                });
                vbox.append(item);
            }
            toolbar.append(addBtn);

            const duplicateBtn = new Gtk.Button({ icon_name: "edit-copy-symbolic", tooltip_text: _("Duplicate Action") });
            this._signals.push({
                widg: duplicateBtn,
                sig: duplicateBtn.connect("clicked", () => this._lblDuplicate())
            });
            toolbar.append(duplicateBtn);

            const deleteBtn = new Gtk.Button({ icon_name: "list-remove-symbolic", tooltip_text: _("Delete Action") });
            this._signals.push({
                widg: deleteBtn,
                sig: deleteBtn.connect("clicked", () => this._lblDelete())
            });
            toolbar.append(deleteBtn);

            const spacer = new Gtk.Box({ hexpand: true });
            toolbar.append(spacer);

            const importBtn = new Gtk.Button({ icon_name: "document-open-symbolic", tooltip_text: _("Import Actions") });
            this._signals.push({
                widg: importBtn,
                sig: importBtn.connect("clicked", (btn) => this._getSrcFile(btn))
            });
            toolbar.append(importBtn);

            const exportBtn = new Gtk.Button({ icon_name: "document-save-as-symbolic", tooltip_text: _("Export Actions") });
            this._signals.push({
                widg: exportBtn,
                sig: exportBtn.connect("clicked", (btn) => this._exportLbls(btn))
            });
            toolbar.append(exportBtn);

            return toolbar;
        }

        _jsonFilter() {
            const filter = new Gtk.FileFilter({ name: _("JSON files") });
            filter.add_pattern("*.json");
            const filters = new Gio.ListStore({ item_type: Gtk.FileFilter });
            filters.append(filter);
            return filters;
        }

        _exportLbls(btn) {
            const labelData = {};
            labelData.order = this._orderModel.getAll().map(({ id, label, type }) => ({ id, label, type }));
            labelData.apis = this._apiModel.getAll().map(a => {
                const auth = { ...a.auth };
                SecretUtils.SECRET_FIELDS.forEach(f => delete auth[f]);
                return { ...a, auth };
            });
            labelData.fileMgmt = this._fmModel.getAll();
            labelData.cmds = this._cmdModel.getAll();

            const dialog = new Gtk.FileDialog({
                title: _("Export Actions"),
                initial_name: "action-station-GE.json",
                initial_folder: Gio.File.new_for_path(DataIEUtils.defaultExportDir()),
                filters: this._jsonFilter(),
            });

            dialog.save(btn.get_root(), null, (d, res) => {
                let file;
                try {
                    file = d.save_finish(res);
                } catch (e) {
                    return;
                }

                try {
                    DataIEUtils.exportSchema(file.get_path(), JSON.stringify(labelData, null, 2));
                    this._showMessage(_("Export successful. Secrets (keys, tokens, passwords) are not included."))
                } catch (e) {
                    this._showMessage(`${_("Failed to export")}: ${e.message}`)
                }
            });
        }

        _getSrcFile(btn) {
            const dialog = new Gtk.FileDialog({
                title: _("Select File"),
                filters: this._jsonFilter(),
            });

            dialog.open(btn.get_root(), null, (d, res) => {
                let file;
                try {
                    file = d.open_finish(res);
                } catch (e) {
                    return;
                }

                const path = file?.get_path();
                if (path)
                    this._importLbls(path)
            });
        }

        _normalizeJson(value) {
            if (value === null || value === undefined || value === "")
                return null;
            return typeof value === "string" ? value : JSON.stringify(value);
        }

        _normalizeLbl(type, lbl) {
            if (typeof lbl !== "object" || lbl === null || typeof lbl.label !== "string" || !lbl.label.trim())
                return null;

            if (type === "API") {
                if (typeof lbl.server !== "string" || !lbl.server.trim())
                    return null;
                const auth = typeof lbl.auth === "object" && lbl.auth !== null && AUTH_TYPES.includes(lbl.auth.type) ? lbl.auth : { type: "No" };
                return {
                    id: GLib.uuid_string_random(),
                    label: lbl.label,
                    method: METHODS.includes(lbl.method) ? lbl.method : "GET",
                    server: lbl.server,
                    auth,
                    headers: this._normalizeJson(lbl.headers),
                    params: this._normalizeJson(lbl.params),
                    body: this._normalizeJson(lbl.body),
                    copyField: typeof lbl.copyField === "string" ? lbl.copyField : "",
                    icon: typeof lbl.icon === "string" ? lbl.icon : "",
                    popup: !!lbl.popup
                };
            }

            if (type === "FILE") {
                if (typeof lbl.server !== "string" || !lbl.server.trim() || typeof lbl.user !== "string" || !lbl.user.trim())
                    return null;
                return {
                    id: GLib.uuid_string_random(),
                    label: lbl.label,
                    protocol: PROTOCOLS.includes(lbl.protocol) ? lbl.protocol : "SFTP",
                    user: lbl.user,
                    server: lbl.server,
                    icon: typeof lbl.icon === "string" ? lbl.icon : "",
                };
            }

            if (typeof lbl.command !== "string")
                return null;
            return {
                id: GLib.uuid_string_random(),
                label: lbl.label,
                command: lbl.command,
                useTerminal: lbl.useTerminal ?? true,
                useShell: !!lbl.useShell,
                workDir: typeof lbl.workDir === "string" ? lbl.workDir : "",
                preferredTerminal: typeof lbl.preferredTerminal === "string" ? lbl.preferredTerminal : "",
                statusCommand: typeof lbl.statusCommand === "string" ? lbl.statusCommand : "",
                showInPanel: !!lbl.showInPanel,
                icon: typeof lbl.icon === "string" ? lbl.icon : ""
            };
        }

        async _importLbls(path) {
            let labelData;
            try {
                labelData = DataIEUtils.importSchema(path);
            } catch (e) {
                this._showMessage(`${_("Failed to import")}: ${e.message}`);
                return;
            }
            if (!labelData || typeof labelData !== "object")
                return;

            const list = v => Array.isArray(v) ? v : [];
            const records = [
                ...list(labelData.apis).map(r => ({ type: "API", r })),
                ...list(labelData.fileMgmt).map(r => ({ type: "FILE", r })),
                ...list(labelData.cmds).map(r => ({ type: "CMD", r })),
            ];
            const rank = new Map(list(labelData.order).map((o, i) => [o?.id, i]));
            records.sort((a, b) => (rank.get(a.r?.id) ?? Infinity) - (rank.get(b.r?.id) ?? Infinity));

            let imported = 0;
            let skipped = 0;
            for (const { type, r } of records) {
                const lbl = this._normalizeLbl(type, r);
                if (!lbl) {
                    skipped++;
                    continue;
                }

                if (type === "API") {
                    try {
                        await SecretUtils.extractSecrets(lbl);
                    } catch (e) {
                        logError(e, "Action Station: failed to store imported secrets");
                    }
                    this._apiAdd(lbl);
                } else if (type === "FILE") {
                    this._fileTransferAdd(lbl);
                } else {
                    this._commandAdd(lbl);
                }
                imported++;
            }

            let msg = `${_("Imported actions")}: ${imported}`;
            if (skipped)
                msg += ` (${_("skipped invalid")}: ${skipped})`;
            this._showMessage(msg);
        }

        _updateSidebar(action, type) {
            const row = this._buildRow({ id: action.id, label: action.label, type });
            this._listBox.append(row);
            this._orderModel.add({ id: action.id, label: action.label, type });
            return row;
        }

        _apiAdd(newApi = null) {
            const defaultApi = {
                id: GLib.uuid_string_random(),
                label: `API ${Date.now()}`,
                method: "GET",
                server: "localhost",
                auth: { type: "No" },
                headers: null,
                params: null,
                body: null,
                copyField: "",
                icon: "",
                popup: false
            };
            newApi ??= defaultApi;

            this._apiModel.add(newApi);
            return this._updateSidebar(newApi, "API");
        }

        _fileTransferAdd(newFp = null) {
            const defaultFp = {
                id: GLib.uuid_string_random(),
                label: `FM ${Date.now()}`,
                protocol: "SFTP",
                user: "root",
                server: "localhost",
                icon: "",
            };
            newFp ??= defaultFp;

            this._fmModel.add(newFp);
            return this._updateSidebar(newFp, "FILE");
        }

        _commandAdd(newCmd = null) {
            const defaultCmd = {
                id: GLib.uuid_string_random(),
                label: `CMD ${Date.now()}`,
                command: "echo 'Hello World'",
                useTerminal: true,
                useShell: true,
                workDir: "",
                preferredTerminal: "",
                statusCommand: "",
                showInPanel: false,
                icon: ""
            };
            newCmd ??= defaultCmd;

            this._cmdModel.add(newCmd);
            return this._updateSidebar(newCmd, "CMD");
        }

        _modelFor(type) {
            if (type === "API") return this._apiModel;
            if (type === "FILE") return this._fmModel;
            if (type === "CMD") return this._cmdModel;
            return null;
        }

        async _lblDuplicate() {
            const selected = this._listBox.get_selected_row();
            if (!selected)
                return;

            const type = selected.actionType;
            const original = this._modelFor(type)?.get(selected.actionId);
            if (!original)
                return;

            const copy = { ...JSON.parse(JSON.stringify(original)), id: GLib.uuid_string_random(), label: `${original.label} (${_("copy")})` };

            let row;
            if (type === "API") {
                try {
                    await SecretUtils.copySecrets(original.id, copy.id);
                } catch (e) {
                    logError(e, "Action Station: failed to copy secrets");
                }
                row = this._apiAdd(copy);
            } else if (type === "FILE") {
                row = this._fileTransferAdd(copy);
            } else {
                row = this._commandAdd(copy);
            }

            this._moveLbl(copy.id, selected.get_index() + 1);
            this._listBox.select_row(row);
        }

        _lblDelete() {
            const row = this._listBox.get_selected_row();
            if (!row)
                return;

            const dialog = new Adw.AlertDialog({
                heading: _("Delete Action?"),
                body: `"${row.lblWidget.label}" ${_("will be permanently removed.")}`,
            });
            dialog.add_response("cancel", _("Cancel"));
            dialog.add_response("delete", _("Delete"));
            dialog.set_response_appearance("delete", Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response("cancel");
            dialog.set_close_response("cancel");

            dialog.choose(this, null, (d, res) => {
                if (d.choose_finish(res) === "delete")
                    this._removeLbl(row);
            });
        }

        _removeLbl(row) {
            const id = row.actionId;
            const type = row.actionType;

            this._modelFor(type)?.remove(id);
            this._orderModel.remove(id);

            if (type === "API")
                SecretUtils.clearSecrets(id).catch(e => logError(e, "Action Station: failed to clear secrets"));

            this._listBox.remove(row);
        }

        _buildHeader(label) {
            return new Gtk.Label({
                halign: Gtk.Align.START,
                label,
                margin_top: 10,
                opacity: 0.7
            });
        }

        _buildIconButton() {
            this._iconBtn = buildIconPicker(name => this._setIcon(name));
            this._iconBtn.icon_name = DEFAULT_ICONS.CMD;
            return this._iconBtn;
        }

        _setIcon(name) {
            const type = this._listBox.get_selected_row()?.actionType;
            this._iconName = name;
            this._iconBtn.icon_name = name || DEFAULT_ICONS[type] || DEFAULT_ICONS.CMD;
            this._onFieldChanged();
        }

        _buildInfoHeader(label, info) {
            const header = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, margin_top: 10 });
            header.append(new Gtk.Label({ label, halign: Gtk.Align.START, hexpand: true, opacity: 0.7 }));

            const infoBtn = new Gtk.MenuButton({
                icon_name: "dialog-information-symbolic",
                valign: Gtk.Align.CENTER,
                popover: new Gtk.Popover({
                    child: new Gtk.Label({
                        label: info,
                        wrap: true,
                        max_width_chars: 36,
                        margin_top: 6,
                        margin_bottom: 6,
                        margin_start: 6,
                        margin_end: 6
                    })
                })
            });
            infoBtn.add_css_class("flat");
            infoBtn.add_css_class("circular");
            header.append(infoBtn);

            return header;
        }

        _buildErrorLabel(label) {
            const error = new Gtk.Label({ label, halign: Gtk.Align.START, visible: false });
            error.add_css_class("error");
            return error;
        }

        _buildDropDown(items) {
            const dropDown = Gtk.DropDown.new_from_strings(items.map(([, name]) => name));
            dropDown.ids = items.map(([id]) => id);
            return dropDown;
        }

        _getDropDownId(dropDown) {
            return dropDown.ids[dropDown.selected];
        }

        _setDropDownId(dropDown, id) {
            const i = dropDown.ids.indexOf(id);
            dropDown.selected = i < 0 ? 0 : i;
        }

        _buildRightColumn() {
            this._details = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 6,
                margin_start: 12,
                margin_end: 22,
                width_request: 293,
                hexpand: true,
                vexpand: true
            });

            this._details.append(new Gtk.Label({
                halign: Gtk.Align.START,
                label: _("Label"),
                opacity: 0.7
            }));

            this._lbl = new Gtk.Entry({ placeholder_text: _("Label"), hexpand: true });
            this._labelError = this._buildErrorLabel(_("Label cannot be empty"));
            const lblRow = new Gtk.Box({ spacing: 6 });
            lblRow.append(this._buildIconButton());
            lblRow.append(this._lbl);
            this._details.append(lblRow);
            this._details.append(this._labelError);

            this._details.append(this._buildApiDetails());

            this._details.append(this._buildFmDetails());

            this._details.append(this._buildCmdDetails());

            this._testBtn = new Gtk.Button({ label: _("Run"), halign: Gtk.Align.START, margin_top: 10 });
            this._signals.push({
                widg: this._testBtn,
                sig: this._testBtn.connect("clicked", () => this._testAction())
            });
            this._details.append(this._testBtn);

            this._signals.push({
                widg: this._lbl,
                sig: this._lbl.connect("changed", () => this._onFieldChanged())
            });

            this._onSelectionChanged();

            return this._details;
        }

        _buildJsonInput() {
            const view = new Gtk.TextView({
                monospace: true,
                wrap_mode: Gtk.WrapMode.WORD_CHAR,
                accepts_tab: false,
                top_margin: 6,
                bottom_margin: 6,
                left_margin: 8,
                right_margin: 8,
            });
            const scroll = new Gtk.ScrolledWindow({
                min_content_height: 90,
                max_content_height: 240,
                propagate_natural_height: true,
                hscrollbar_policy: Gtk.PolicyType.NEVER,
                child: view,
            });
            const frame = new Gtk.Frame({ child: scroll });
            return { view, frame };
        }

        _viewText(view) {
            const buffer = view.get_buffer();
            const [start, end] = buffer.get_bounds();
            return buffer.get_text(start, end, false);
        }

        _buildJsonField(labelText) {
            const input = this._buildJsonInput();

            const header = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, margin_top: 10 });
            header.append(new Gtk.Label({ label: labelText, halign: Gtk.Align.START, hexpand: true, opacity: 0.7 }));
            const formatBtn = new Gtk.Button({ label: _("Format") });
            formatBtn.add_css_class("flat");
            this._signals.push({
                widg: formatBtn,
                sig: formatBtn.connect("clicked", () => this._formatJson(input.view, error))
            });
            header.append(formatBtn);

            const error = this._buildErrorLabel("");

            const container = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2 });
            container.append(header);
            container.append(input.frame);
            container.append(error);

            return { view: input.view, container, error };
        }

        _validateJson(text, requireObject) {
            if (!text)
                return { ok: true };
            let parsed;
            try {
                parsed = JSON.parse(text);
            } catch (e) {
                return { ok: false, msg: _("Invalid JSON") };
            }
            if (requireObject && (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)))
                return { ok: false, msg: _("Must be a JSON object") };
            return { ok: true };
        }

        _formatJson(view, error) {
            const text = this._viewText(view).trim();
            if (!text)
                return;
            try {
                view.get_buffer().set_text(JSON.stringify(JSON.parse(text), null, 2), -1);
            } catch (e) {
                error.label = _("Invalid JSON");
                error.visible = true;
            }
        }

        _buildApiDetails() {
            this._apiDetails = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 })

            this._apiDetails.append(this._buildHeader(_("Options")));
            this._methodCombo = this._buildDropDown(METHODS.map(m => [m, m]));
            this._apiDetails.append(this._methodCombo);

            this._apiServer = new Gtk.Entry({ placeholder_text: _("Path URL") });
            this._apiServerError = this._buildErrorLabel(_("Server URL cannot be empty"));
            this._apiDetails.append(this._apiServer);
            this._apiDetails.append(this._apiServerError);

            this._apiDetails.append(this._buildHeader(_("Authorization")));
            this._authCombo = this._buildDropDown([
                ["No", _("No Auth")],
                ["Key", _("Api Key")],
                ["Basic", _("Basic")],
                ["Bearer", _("Bearer")]
            ]);
            this._apiDetails.append(this._authCombo);
            this._headerName = new Gtk.Entry({ placeholder_text: _("Header Name"), visible: false });
            this._apiDetails.append(this._headerName);
            this._apiKey = new Gtk.PasswordEntry({ placeholder_text: _("API Key"), show_peek_icon: true, visible: false });
            this._apiDetails.append(this._apiKey);
            this._bearerKey = new Gtk.PasswordEntry({ placeholder_text: _("Bearer Key"), show_peek_icon: true, visible: false });
            this._apiDetails.append(this._bearerKey);
            this._userBasic = new Gtk.Entry({ placeholder_text: _("Username"), visible: false });
            this._apiDetails.append(this._userBasic);
            this._passBasic = new Gtk.PasswordEntry({ placeholder_text: _("Password"), show_peek_icon: true, visible: false });
            this._apiDetails.append(this._passBasic);

            const headersField = this._buildJsonField(_("Headers - (JSON object)"));
            this._headersJson = headersField.view;
            this._headersError = headersField.error;
            this._apiDetails.append(headersField.container);

            const paramsField = this._buildJsonField(_("Params - (JSON object)"));
            this._paramsJson = paramsField.view;
            this._paramsError = paramsField.error;
            this._apiDetails.append(paramsField.container);

            const bodyField = this._buildJsonField(_("Body - (JSON)"));
            this._bodyJson = bodyField.view;
            this._bodyError = bodyField.error;
            this._apiDetails.append(bodyField.container);

            this._apiDetails.append(this._buildInfoHeader(_("Copy Field"), _("Copies only this field of a JSON response, e.g. data.items[0].id. Falls back to the full response.")));
            this._copyField = new Gtk.Entry({ placeholder_text: _("e.g. data.token (Optional)") });
            this._apiDetails.append(this._copyField);

            this._popupResponse = new Gtk.CheckButton({ label: _("Popup Response") });
            this._apiDetails.append(this._popupResponse);

            this._signals.push({
                widg: this._popupResponse,
                sig: this._popupResponse.connect("toggled", () => { this._onApiChanged() })
            });

            this._signals.push({
                widg: this._authCombo,
                sig: this._authCombo.connect("notify::selected", () => {
                    this._updateAuthVisibility();
                    this._onApiChanged();
                    this._onApiSecretChanged();
                })
            });

            this._signals.push({
                widg: this._methodCombo,
                sig: this._methodCombo.connect("notify::selected", () => this._onApiChanged())
            });

            [
                this._apiServer,
                this._headerName,
                this._userBasic,
                this._copyField
            ].forEach(i => {
                this._signals.push({
                    widg: i,
                    sig: i.connect("changed", () => this._onApiChanged())
                });
            });

            [
                this._apiKey,
                this._bearerKey,
                this._passBasic
            ].forEach(i => {
                this._signals.push({
                    widg: i,
                    sig: i.connect("changed", () => this._onApiSecretChanged())
                });
            });

            [this._headersJson, this._paramsJson, this._bodyJson].forEach(v => {
                const buffer = v.get_buffer();
                this._signals.push({
                    widg: buffer,
                    sig: buffer.connect("changed", () => this._onApiChanged())
                });
            });

            return this._apiDetails
        }

        _updateAuthVisibility() {
            const authType = this._getDropDownId(this._authCombo);

            this._headerName.visible = authType === "Key";
            this._apiKey.visible = authType === "Key";
            this._bearerKey.visible = authType === "Bearer";
            this._userBasic.visible = authType === "Basic";
            this._passBasic.visible = authType === "Basic";
        }

        _buildFmDetails() {
            this._fmDetails = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 })

            this._fmDetails.append(this._buildHeader(_("Protocol")));
            this._protocolCombo = this._buildDropDown(PROTOCOLS.map(p => [p, p]));
            this._fmDetails.append(this._protocolCombo);

            this._fmDetails.append(this._buildInfoHeader(_("Details"), _("SSH keys are picked up automatically. For a specific key or port, use a Host alias from ~/.ssh/config as the server.")));

            this._fmServer = new Gtk.Entry({ placeholder_text: _("Path URL") });
            this._fmServerError = this._buildErrorLabel(_("Server URL cannot be empty"));
            this._fmDetails.append(this._fmServer);
            this._fmDetails.append(this._fmServerError);

            this._user = new Gtk.Entry({ placeholder_text: _("User") });
            this._userError = this._buildErrorLabel(_("User cannot be empty"));
            this._fmDetails.append(this._user);
            this._fmDetails.append(this._userError);

            this._signals.push({
                widg: this._protocolCombo,
                sig: this._protocolCombo.connect("notify::selected", () => this._onFmChanged())
            });

            [
                this._user,
                this._fmServer,
            ].forEach(i => {
                this._signals.push({
                    widg: i,
                    sig: i.connect("changed", () => this._onFmChanged())
                });
            });

            return this._fmDetails;
        }

        _buildCmdDetails() {
            this._cmdDetails = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 });

            this._cmdDetails.append(this._buildInfoHeader(_("Shell Command"), _("Run through Shell allows pipes, && and variables. Commands starting with sudo always open in a terminal.")));

            this._cmdEntry = new Gtk.Entry({ placeholder_text: _("e.g. ./your-command.sh") });
            this._cmdDetails.append(this._cmdEntry);

            this._cmdWorkDir = new Gtk.Entry({ placeholder_text: _("Working Directory (Optional)") });
            this._cmdDetails.append(this._cmdWorkDir);

            this._cmdPreferredTerminal = new Gtk.Entry({ placeholder_text: _("System default (e.g. ptyxis, gnome-terminal)") });
            this._cmdDetails.append(this._cmdPreferredTerminal);

            this._useTerminalToggle = new Gtk.CheckButton({ label: _("Run in Terminal") });
            this._cmdDetails.append(this._useTerminalToggle);

            this._useShellToggle = new Gtk.CheckButton({ label: _("Run through Shell") });
            this._cmdDetails.append(this._useShellToggle);

            this._cmdDetails.append(this._buildInfoHeader(_("Toggle"), _("Makes this a switch. Exit code 0 means on, e.g. systemctl is-active --quiet foo.")));
            this._cmdStatus = new Gtk.Entry({ placeholder_text: _("Status command (Optional)") });
            this._cmdDetails.append(this._cmdStatus);

            this._showInPanelToggle = new Gtk.CheckButton({ label: _("Show in top bar when on"), sensitive: false });
            this._cmdDetails.append(this._showInPanelToggle);

            [this._cmdEntry, this._cmdWorkDir, this._cmdPreferredTerminal, this._cmdStatus].forEach(w => {
                this._signals.push({
                    widg: w,
                    sig: w.connect("changed", () => this._onCmdChanged())
                });
            });

            [this._useTerminalToggle, this._useShellToggle, this._showInPanelToggle].forEach(w => {
                this._signals.push({
                    widg: w,
                    sig: w.connect("toggled", () => this._onCmdChanged())
                });
            });

            return this._cmdDetails;
        }

        _onSelectionChanged() {
            const row = this._listBox.get_selected_row();
            if (!row) {
                this._details.set_visible(false);
                this._currentId = undefined;
                return;
            }
            const type = row.actionType;
            this._currentId = row.actionId;

            this._loading = true;
            try {
                this._labelError.visible = false;
                if (type === "API") {
                    this._updateApiSelected();
                } else if (type === "FILE") {
                    this._updateFmSelected();
                } else if (type === "CMD") {
                    this._updateCmdSelected();
                }
            } finally {
                this._loading = false;
            }

            this._details.set_visible(true);
        }

        _loadIcon(name, type) {
            this._iconName = name || "";
            this._iconBtn.icon_name = name || DEFAULT_ICONS[type];
        }

        _updateApiSelected() {
            this._apiDetails.set_visible(true);
            this._fmDetails.set_visible(false);
            this._cmdDetails.set_visible(false);

            const api = this._apiModel.get(this._currentId);
            if (!api) return;

            this._lbl.set_text(api.label);
            this._loadIcon(api.icon, "API");
            this._setDropDownId(this._methodCombo, api.method);
            this._apiServer.set_text(api.server);
            this._apiServerError.visible = false;

            this._headerName.set_text("");
            this._apiKey.set_text("");
            this._bearerKey.set_text("");
            this._userBasic.set_text("");
            this._passBasic.set_text("");
            this._setDropDownId(this._authCombo, api.auth?.type);
            this._updateAuthVisibility();
            switch (api.auth?.type) {
                case "Key":
                    this._headerName.set_text(api.auth.headerName || "");
                    break;
                case "Basic":
                    this._userBasic.set_text(api.auth.user || "");
                    break;
            }
            this._loadApiSecrets(api);

            this._headersJson.get_buffer().set_text(api.headers ?? "", -1);
            this._paramsJson.get_buffer().set_text(api.params ?? "", -1);
            this._bodyJson.get_buffer().set_text(api.body ?? "", -1);
            this._headersError.visible = false;
            this._paramsError.visible = false;
            this._bodyError.visible = false;
            this._copyField.set_text(api.copyField ?? "");
            this._popupResponse.set_active(!!api.popup);
        }

        async _loadApiSecrets(api) {
            const id = api.id;
            const entries = { apiKey: this._apiKey, bearerKey: this._bearerKey, pass: this._passBasic };

            for (const field of SecretUtils.secretsFor(api.auth?.type)) {
                let value;
                try {
                    value = api.auth[field] || await SecretUtils.lookupSecret(id, field);
                } catch (e) {
                    logError(e, "Action Station: failed to read secret");
                    continue;
                }
                if (this._currentId !== id)
                    return;

                this._loading = true;
                try {
                    entries[field].set_text(value);
                } finally {
                    this._loading = false;
                }
            }
        }

        _updateFmSelected() {
            this._apiDetails.set_visible(false);
            this._cmdDetails.set_visible(false);
            this._fmDetails.set_visible(true);

            const fm = this._fmModel.get(this._currentId);
            if (!fm) return;

            this._lbl.set_text(fm.label);
            this._loadIcon(fm.icon, "FILE");
            this._setDropDownId(this._protocolCombo, fm.protocol);
            this._user.set_text(fm.user);
            this._fmServer.set_text(fm.server);
            this._userError.visible = false;
            this._fmServerError.visible = false;
        }

        _updateCmdSelected() {
            this._apiDetails.set_visible(false);
            this._cmdDetails.set_visible(true);
            this._fmDetails.set_visible(false);

            const cmd = this._cmdModel.get(this._currentId);
            if (!cmd) return;

            this._lbl.set_text(cmd.label);
            this._loadIcon(cmd.icon, "CMD");
            this._cmdEntry.set_text(cmd.command || "");
            this._cmdWorkDir.set_text(cmd.workDir || "");
            this._cmdPreferredTerminal.set_text(cmd.preferredTerminal || "");
            this._useTerminalToggle.set_active(cmd.useTerminal ?? true);
            this._useShellToggle.set_active(!!cmd.useShell);
            this._cmdStatus.set_text(cmd.statusCommand || "");
            this._showInPanelToggle.set_active(!!cmd.showInPanel);
            this._showInPanelToggle.sensitive = !!cmd.statusCommand;
        }

        _onFieldChanged() {
            const row = this._listBox.get_selected_row();
            if (!row)
                return;
            const type = row.actionType;

            if (type === "API") {
                this._onApiChanged(row);
            } else if (type === "FILE") {
                this._onFmChanged(row);
            } else if (type === "CMD") {
                this._onCmdChanged(row);
            }
        }

        _onApiChanged(row) {
            if (this._loading || this._currentId === undefined)
                return;
            let valid = true;

            const label = this._lbl.get_text().trim();
            const server = this._apiServer.get_text().trim();

            if (!label) {
                this._labelError.visible = true;
                valid = false;
            } else {
                this._labelError.visible = false;
            }

            if (!server) {
                this._apiServerError.visible = true;
                valid = false;
            } else {
                this._apiServerError.visible = false;
            }

            const headers = this._viewText(this._headersJson).trim();
            const params = this._viewText(this._paramsJson).trim();
            const body = this._viewText(this._bodyJson).trim();

            [
                [headers, this._headersError, true],
                [params, this._paramsError, true],
                [body, this._bodyError, false]
            ].forEach(([text, error, requireObject]) => {
                const check = this._validateJson(text, requireObject);
                error.label = check.msg ?? "";
                error.visible = !check.ok;
                if (!check.ok)
                    valid = false;
            });

            if (!valid)
                return;

            const api = {
                id: this._currentId,
                label,
                method: this._getDropDownId(this._methodCombo),
                server,
                auth: this._getAuthData(),
                headers,
                params,
                body,
                copyField: this._copyField.get_text().trim(),
                icon: this._iconName ?? "",
                popup: this._popupResponse.get_active()
            };

            const order = {
                id: this._currentId,
                label,
                type: "API",
                trigger: !this._orderModel.get(this._currentId).trigger
            };

            this._apiModel.update(this._currentId, api);
            this._orderModel.update(this._currentId, order)

            row ??= this._listBox.get_selected_row();
            if (row) row.lblWidget.label = label;
        }

        _onApiSecretChanged() {
            if (this._loading || this._currentId === undefined)
                return;

            const id = this._currentId;
            const active = SecretUtils.secretsFor(this._getDropDownId(this._authCombo));
            const values = { apiKey: this._apiKey.get_text().trim(), bearerKey: this._bearerKey.get_text().trim(), pass: this._passBasic.get_text().trim() };

            for (const field of SecretUtils.SECRET_FIELDS) {
                SecretUtils.storeSecret(id, field, active.includes(field) ? values[field] : "")
                    .catch(e => logError(e, "Action Station: failed to store secret"));
            }
        }

        _onFmChanged(row) {
            if (this._loading || this._currentId === undefined)
                return;

            let valid = true;

            const label = this._lbl.get_text().trim();
            const user = this._user.get_text().trim()
            const server = this._fmServer.get_text().trim();

            if (!label) {
                this._labelError.visible = true;
                valid = false;
            } else {
                this._labelError.visible = false;
            }

            if (!user) {
                this._userError.visible = true;
                valid = false;
            } else {
                this._userError.visible = false;
            }

            if (!server) {
                this._fmServerError.visible = true;
                valid = false;
            } else {
                this._fmServerError.visible = false;
            }
            if (!valid)
                return;

            const fm = {
                id: this._currentId,
                label,
                protocol: this._getDropDownId(this._protocolCombo),
                user,
                server,
                icon: this._iconName ?? ""
            };
            const order = {
                id: this._currentId,
                label,
                type: "FILE",
                trigger: !this._orderModel.get(this._currentId).trigger
            };

            this._fmModel.update(this._currentId, fm);
            this._orderModel.update(this._currentId, order);

            row ??= this._listBox.get_selected_row();
            if (row) row.lblWidget.label = label;
        }

        _onCmdChanged(row) {
            if (this._loading || this._currentId === undefined)
                return;

            const label = this._lbl.get_text().trim();
            if (!label) {
                this._labelError.visible = true;
                return;
            }
            this._labelError.visible = false;

            const cmdData = {
                id: this._currentId,
                label,
                command: this._cmdEntry.get_text().trim(),
                workDir: this._cmdWorkDir.get_text().trim(),
                useTerminal: this._useTerminalToggle.get_active(),
                useShell: this._useShellToggle.get_active(),
                preferredTerminal: this._cmdPreferredTerminal.get_text().trim(),
                statusCommand: this._cmdStatus.get_text().trim(),
                showInPanel: this._showInPanelToggle.get_active(),
                icon: this._iconName ?? ""
            };
            this._showInPanelToggle.sensitive = !!cmdData.statusCommand;

            const order = {
                id: this._currentId,
                label,
                type: "CMD",
                trigger: !this._orderModel.get(this._currentId).trigger
            };

            this._cmdModel.update(this._currentId, cmdData);
            this._orderModel.update(this._currentId, order);

            row ??= this._listBox.get_selected_row();
            if (row) row.lblWidget.label = label;
        }

        _getAuthData() {
            const type = this._getDropDownId(this._authCombo);

            switch (type) {
                case "Key":
                    return { type, headerName: this._headerName.get_text().trim() };

                case "Basic":
                    return { type, user: this._userBasic.get_text().trim() };

                default:
                    return { type };
            }
        }

        async _testAction() {
            const row = this._listBox.get_selected_row();
            if (!row)
                return;

            const id = row.actionId;
            const type = row.actionType;
            this._testBtn.sensitive = false;
            try {
                if (type === "API") {
                    const a = this._apiModel.get(id);
                    const auth = await SecretUtils.resolveAuth(a.id, a.auth);
                    const response = await HttpCallUtils.callApi(this._session, a.method, a.server, auth, a.params, a.body, a.headers);
                    let pretty;
                    try {
                        pretty = JSON.stringify(JSON.parse(response), null, 2);
                    } catch (e) {
                        pretty = response;
                    }

                    const field = HttpCallUtils.extractField(response, a.copyField);
                    this._copyText(field.value);

                    let copied;
                    if (!a.copyField)
                        copied = this._buildCopiedRow(_("Full response"), _("Copied to clipboard"));
                    else if (field.ok)
                        copied = this._buildCopiedRow(field.value, `${a.copyField} · ${_("copied to clipboard")}`);
                    else if (field.reason === "notJson")
                        copied = this._buildCopiedRow(_("Response isn't JSON"), _("Full response copied instead"), true);
                    else
                        copied = this._buildCopiedRow(`"${a.copyField}" ${_("not found")}`, _("Full response copied instead"), true);

                    this._showOutput(a.label, pretty, copied);
                } else if (type === "FILE") {
                    const f = this._fmModel.get(id);
                    await RemoteFileUtils.openRemoteInFiles(f.protocol, f.user, f.server, new Gtk.MountOperation({ parent: this.get_root() }),
                        () => this._showMessage(`${_("Mounting")} ${f.server}...`));
                } else if (type === "CMD") {
                    const c = this._cmdModel.get(id);
                    const result = await ShellUtils.runCommand(c.command, c.useTerminal, c.workDir, c.preferredTerminal, c.useShell);
                    let msg = result.inTerminal ? _("Opened in terminal") : _("Command completed");
                    if (c.statusCommand && !result.inTerminal)
                        msg += ` · ${await ShellUtils.checkStatus(c.statusCommand, c.workDir) ? _("now ON") : _("now OFF")}`;
                    if (result.output.trim())
                        this._showOutput(c.label, result.output, this._buildCopiedRow(msg, null));
                    else
                        this._showMessage(msg);
                }
            } catch (e) {
                this._showMessage(`${_("Error")}: ${e.message}`);
            } finally {
                this._testBtn.sensitive = true;
            }
        }

        _copyText(text) {
            this.get_clipboard().set_content(Gdk.ContentProvider.new_for_value(text));
        }

        _buildCopiedRow(title, subtitle, warning = false) {
            const row = new Adw.ActionRow({ title, subtitle: subtitle ?? "", title_lines: 1, subtitle_lines: 1, use_markup: false });
            row.add_prefix(new Gtk.Image({ icon_name: warning ? "dialog-warning-symbolic" : "object-select-symbolic" }));
            if (warning)
                row.add_css_class("warning");

            const list = new Gtk.ListBox({ selection_mode: Gtk.SelectionMode.NONE, margin_top: 12, margin_start: 12, margin_end: 12 });
            list.add_css_class("boxed-list");
            list.append(row);
            return list;
        }

        _showOutput(heading, text, top = null) {
            const view = new Gtk.TextView({
                monospace: true,
                editable: false,
                cursor_visible: false,
                wrap_mode: Gtk.WrapMode.WORD_CHAR,
                top_margin: 12,
                bottom_margin: 12,
                left_margin: 12,
                right_margin: 12,
            });
            view.get_buffer().set_text(text, -1);

            const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
            if (top)
                content.append(top);
            const frame = new Gtk.Frame({
                child: new Gtk.ScrolledWindow({ child: view, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER }),
                margin_top: 12,
                margin_bottom: 12,
                margin_start: 12,
                margin_end: 12,
            });
            content.append(frame);

            const toast = new Adw.ToastOverlay({ child: content });

            const copyBtn = new Gtk.Button({ label: _("Copy All"), halign: Gtk.Align.CENTER, margin_top: 6, margin_bottom: 12 });
            copyBtn.add_css_class("pill");
            copyBtn.connect("clicked", () => {
                this._copyText(text);
                toast.add_toast(new Adw.Toast({ title: _("Copied to clipboard"), timeout: 2 }));
            });

            const toolbarView = new Adw.ToolbarView({ content: toast });
            toolbarView.add_top_bar(new Adw.HeaderBar());
            toolbarView.add_bottom_bar(copyBtn);

            const dialog = new Adw.Dialog({
                title: heading,
                content_width: 480,
                content_height: 560,
                child: toolbarView,
            });
            dialog.present(this);
        }

        _showMessage(message) {
            this._window.add_toast(new Adw.Toast({ title: message, use_markup: false }));
        }
    });
