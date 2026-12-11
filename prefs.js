import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { ActionPrefsWidget } from './ActionPrefsWidget.js';
import { TopBarPrefsPage } from './TopBarPrefsPage.js';
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

export default class ActionStationPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(660, 640);
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(this.dir.get_child("icons").get_path());
        const page = new Adw.PreferencesPage({ title: _("Actions"), icon_name: "view-list-symbolic" });
        const group = new Adw.PreferencesGroup();

        const widget = new ActionPrefsWidget(this, window);
        group.add(widget);

        page.add(group);
        window.add(page);

        window.add(new TopBarPrefsPage(this.getSettings()));
    }
}
