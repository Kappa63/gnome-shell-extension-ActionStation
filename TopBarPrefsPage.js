import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import { MAIN_ICON } from './Utils/IconUtils.js';
import { buildIconPicker } from './IconPicker.js';

export const TopBarPrefsPage = GObject.registerClass(
    class TopBarPrefsPage extends Adw.PreferencesPage {
        _init(settings) {
            super._init({
                title: _("Top Bar"),
                icon_name: "preferences-desktop-display-symbolic",
            });
            this._settings = settings;

            this.add(this._buildIconGroup());
            this.add(this._buildPositionGroup());
            this.add(this._buildTogglesGroup());
        }

        _buildIconGroup() {
            const group = new Adw.PreferencesGroup({ title: _("Main Icon") });

            const picker = buildIconPicker(name => this._settings.set_string("main-icon", name));
            const update = () => {
                picker.icon_name = this._settings.get_string("main-icon") || MAIN_ICON;
            };
            update();
            this._settings.connect("changed::main-icon", update);

            const row = new Adw.ActionRow({ title: _("Icon"), subtitle: _("Default is the Action Station logo") });
            row.add_suffix(picker);
            row.activatable_widget = picker;
            group.add(row);

            return group;
        }

        _buildPositionGroup() {
            const group = new Adw.PreferencesGroup({ title: _("Position") });
            const areas = [["left", _("Left")], ["center", _("Center")], ["right", _("Right")]];

            const areaRow = new Adw.ComboRow({
                title: _("Area"),
                model: Gtk.StringList.new(areas.map(([, name]) => name)),
            });
            const ids = areas.map(([id]) => id);
            areaRow.selected = Math.max(0, ids.indexOf(this._settings.get_string("panel-box")));
            areaRow.connect("notify::selected", () => this._settings.set_string("panel-box", ids[areaRow.selected]));
            group.add(areaRow);

            group.add(this._buildSpinRow("panel-index", _("Order"), _("Position within the area, 0 is first"), 0, 50));

            return group;
        }

        _buildTogglesGroup() {
            const group = new Adw.PreferencesGroup({
                title: _("Toggle Icons"),
                description: _("Icons of toggles set to show in the top bar while on"),
            });

            const afterRow = new Adw.SwitchRow({ title: _("Place After Main Icon") });
            this._settings.bind("indicators-after", afterRow, "active", Gio.SettingsBindFlags.DEFAULT);
            group.add(afterRow);

            group.add(this._buildSpinRow("indicator-spacing", _("Spacing Between Icons"), _("In pixels"), 0, 32));
            group.add(this._buildSpinRow("main-icon-spacing", _("Spacing From Main Icon"), _("In pixels"), 0, 32));
            group.add(this._buildSpinRow("toggle-interval", _("Refresh Interval"), _("Seconds between status checks"), 2, 3600));

            return group;
        }

        _buildSpinRow(key, title, subtitle, lower, upper) {
            const row = Adw.SpinRow.new_with_range(lower, upper, 1);
            row.title = title;
            row.subtitle = subtitle;
            this._settings.bind(key, row, "value", Gio.SettingsBindFlags.DEFAULT);
            return row;
        }
    });
