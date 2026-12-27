export class ApiError extends Error {
  constructor(status, message, fields = {}, code = "") {
    super(message);
    this.status = status;
    this.fields = fields;
    this.code = code;
  }
}

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "We can't reach the server right now. Check your connection and try again.");
  }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new ApiError(res.status, data?.detail || "Something went wrong. Please try again.", data?.fields || {}, data?.code || "");
  return data;
}

/** Send a file as the raw request body (used for event photos). */
async function upload(path, file) {
  let res;
  try {
    res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": file.type }, body: file });
  } catch {
    throw new ApiError(0, "We can't reach the server right now. Check your connection and try again.");
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new ApiError(res.status, data?.detail || "The upload did not work. Please try again.", data?.fields || {}, data?.code || "");
  return data;
}

export const api = {
  get: (path) => request("GET", path),
  post: (path, body = {}) => request("POST", path, body),
  put: (path, body) => request("PUT", path, body),
  del: (path, body) => request("DELETE", path, body),
  upload,
};
