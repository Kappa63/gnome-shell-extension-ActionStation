import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

function toForm(params) {
    const form = {};
    for (const [key, value] of Object.entries(JSON.parse(params)))
        form[key] = typeof value === "string" ? value : JSON.stringify(value);
    return Soup.form_encode_hash(form);
}

export async function callApi(session, method, url, auth, params, body, headers, cancellable = null) {
    return new Promise((resolve, reject) => {
        let message;
        try {
            message = params?.length ? Soup.Message.new_from_encoded_form(method, url, toForm(params)) : Soup.Message.new(method, url);
        } catch (e) {
            reject(e);
            return;
        }
        if (!message) {
            reject(new Error(`Invalid URL: ${url}`));
            return;
        }

        switch (auth?.type) {
            case "Key":
                message.request_headers.append(auth.headerName, auth.apiKey);
                break;
            case "Bearer":
                message.request_headers.append("Authorization", `Bearer ${auth.bearerKey}`);
                break;
            case "Basic": {
                const encoded = GLib.base64_encode(new TextEncoder().encode(`${auth.user}:${auth.pass}`));
                message.request_headers.append("Authorization", `Basic ${encoded}`);
                break;
            }
        }

        if (headers?.length) {
            try {
                for (const [name, value] of Object.entries(JSON.parse(headers)))
                    message.request_headers.replace(name, String(value));
            } catch (e) {
                reject(e);
                return;
            }
        }

        if (body?.length) {
            const bytes = new TextEncoder().encode(body);
            message.set_request_body_from_bytes("application/json", GLib.Bytes.new(bytes));
        }

        session.send_and_read_async(
            message,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (session, result) => {
                let text;
                try {
                    text = new TextDecoder("utf-8").decode(session.send_and_read_finish(result).toArray());
                } catch (e) {
                    reject(e);
                    return;
                }

                const status = message.status_code;
                if (status >= 200 && status < 300) {
                    resolve(text);
                } else {
                    const detail = text.trim() ? `: ${text.trim().slice(0, 200)}` : "";
                    reject(new Error(`HTTP ${status} ${message.reason_phrase ?? ""}${detail}`));
                }
            }
        );
    });
}

export function extractField(response, path) {
    if (!path?.trim())
        return { ok: true, value: response };

    let data;
    try {
        data = JSON.parse(response);
    } catch (e) {
        return { ok: false, value: response, reason: "notJson" };
    }

    const keys = path.trim().replace(/\[["']?([^\]"']+)["']?\]/g, ".$1").split(".").filter(k => k.length);
    for (const key of keys) {
        if (data === null || typeof data !== "object" || !(key in data))
            return { ok: false, value: response, reason: "notFound" };
        data = data[key];
    }

    return { ok: true, value: typeof data === "string" ? data : JSON.stringify(data, null, 2) };
}
