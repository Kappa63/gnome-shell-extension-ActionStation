import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import { PICKER_ICONS } from './Utils/IconUtils.js';

export function buildIconPicker(onPick) {
    let button;

    const pick = name => {
        onPick(name);
        button.popdown();
    };

    const flowBox = new Gtk.FlowBox({
        selection_mode: Gtk.SelectionMode.NONE,
        max_children_per_line: 7,
        min_children_per_line: 7,
        homogeneous: true,
    });
    for (const name of PICKER_ICONS) {
        const btn = new Gtk.Button({ icon_name: name, tooltip_text: name });
        btn.add_css_class("flat");
        btn.connect("clicked", () => pick(name));
        flowBox.append(btn);
    }

    const nameEntry = new Gtk.Entry({ placeholder_text: _("Or type an icon name"), hexpand: true });
    nameEntry.connect("activate", () => {
        const name = nameEntry.get_text().trim();
        const theme = Gtk.IconTheme.get_for_display(Gdk.Display.get_default());
        if (name && !theme.has_icon(name)) {
            nameEntry.add_css_class("error");
            return;
        }
        nameEntry.remove_css_class("error");
        nameEntry.set_text("");
        pick(name);
    });

    const resetBtn = new Gtk.Button({ label: _("Default") });
    resetBtn.connect("clicked", () => pick(""));

    const entryRow = new Gtk.Box({ spacing: 6 });
    entryRow.append(nameEntry);
    entryRow.append(resetBtn);

    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, margin_top: 6, margin_bottom: 6, margin_start: 6, margin_end: 6 });
    box.append(flowBox);
    box.append(entryRow);

    button = new Gtk.MenuButton({
        tooltip_text: _("Icon"),
        valign: Gtk.Align.CENTER,
        popover: new Gtk.Popover({ child: box })
    });
    return button;
}
