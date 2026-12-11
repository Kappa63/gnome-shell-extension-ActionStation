import Gio from 'gi://Gio';

function isMounted(file) {
    try {
        file.find_enclosing_mount(null);
        return true
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_MOUNTED))
            return false;
        throw e;
    }
}

function mount(file, mountOperation) {
    return new Promise((resolve, reject) => {
        file.mount_enclosing_volume(
            Gio.MountMountFlags.NONE,
            mountOperation ?? Gio.MountOperation.new(),
            null,
            (source, result) => {
                try {
                    source.mount_enclosing_volume_finish(result);
                    resolve();
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.ALREADY_MOUNTED))
                        resolve();
                    else
                        reject(e);
                }
            }
        );
    });
}

export async function openRemoteInFiles(protocol, user, server, mountOperation = null, onMounting = null) {
    const sftpDirUri = `${protocol.toLowerCase()}://${user}@${server}`;
    const loc = Gio.File.new_for_uri(sftpDirUri);

    let mounted = false;
    try {
        mounted = isMounted(loc);
    } catch (e) {
        mounted = false;
    }
    if (!mounted)
        onMounting?.();

    await mount(loc, mountOperation);

    try {
        Gio.AppInfo.launch_default_for_uri(sftpDirUri, null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_MOUNTED))
            throw e;
        await mount(loc, mountOperation);
        Gio.AppInfo.launch_default_for_uri(sftpDirUri, null);
    }
}
