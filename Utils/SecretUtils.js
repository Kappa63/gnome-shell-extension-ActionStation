import Secret from 'gi://Secret';

function schema() {
    return new Secret.Schema("org.gnome.shell.extensions.action-station", Secret.SchemaFlags.NONE, {
        id: Secret.SchemaAttributeType.STRING,
        field: Secret.SchemaAttributeType.STRING,
    });
}

export const SECRET_FIELDS = ["apiKey", "bearerKey", "pass"];

const AUTH_SECRETS = {
    Key: ["apiKey"],
    Bearer: ["bearerKey"],
    Basic: ["pass"],
};

export function secretsFor(authType) {
    return AUTH_SECRETS[authType] ?? [];
}

export function storeSecret(id, field, value) {
    return new Promise((resolve, reject) => {
        if (!value) {
            Secret.password_clear(schema(), { id, field }, null, (_, res) => {
                try {
                    Secret.password_clear_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
            return;
        }

        Secret.password_store(schema(), { id, field }, Secret.COLLECTION_DEFAULT, `Action Station (${field})`, value, null, (_, res) => {
            try {
                Secret.password_store_finish(res);
                resolve();
            } catch (e) {
                reject(e);
            }
        });
    });
}

export function lookupSecret(id, field) {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(schema(), { id, field }, null, (_, res) => {
            try {
                resolve(Secret.password_lookup_finish(res) ?? "");
            } catch (e) {
                reject(e);
            }
        });
    });
}

export function clearSecrets(id) {
    return new Promise((resolve, reject) => {
        Secret.password_clear(schema(), { id }, null, (_, res) => {
            try {
                Secret.password_clear_finish(res);
                resolve();
            } catch (e) {
                reject(e);
            }
        });
    });
}

export async function resolveAuth(id, auth) {
    const resolved = { ...auth };
    for (const field of secretsFor(auth?.type)) {
        if (!resolved[field])
            resolved[field] = await lookupSecret(id, field);
    }
    return resolved;
}

export async function copySecrets(fromId, toId) {
    for (const field of SECRET_FIELDS) {
        const value = await lookupSecret(fromId, field);
        if (value)
            await storeSecret(toId, field, value);
    }
}

export async function extractSecrets(api) {
    if (!api.auth)
        return false;

    let changed = false;
    for (const field of SECRET_FIELDS) {
        if (field in api.auth) {
            if (api.auth[field])
                await storeSecret(api.id, field, api.auth[field]);
            delete api.auth[field];
            changed = true;
        }
    }
    return changed;
}
