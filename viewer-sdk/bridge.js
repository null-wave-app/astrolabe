// Injected before guest HTML. No parent application objects are exposed.
(() => {
  const channel = new MessageChannel();
  const port = channel.port1;
  const controller = new AbortController();
  const pending = new Map();
  let serial = 0;
  const file = (side, info) => {
    if (!info) return null;
    const readBytes = () => new Promise((resolve, reject) => {
      if (controller.signal.aborted) return reject(new Error("Viewer closed"));
      const id = ++serial;
      pending.set(id, { resolve, reject });
      port.postMessage({ type: "read", side, id });
    });
    return Object.freeze({ ...info, readBytes, readText: async () => new TextDecoder().decode(await readBytes()) });
  };
  function close() {
    controller.abort();
    for (const request of pending.values()) request.reject(new Error("Viewer closed"));
    pending.clear();
    port.close();
  }
  const ready = new Promise(resolve => {
    port.onmessage = ({ data }) => {
      if (data.type === "close") return close();
      if (data.type === "open") {
        const { original, modified, ...context } = data.context;
        resolve(Object.freeze({ ...context, original: file("original", original),
          modified: file("modified", modified), signal: controller.signal }));
        return;
      }
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.bytes);
    };
  });
  window.astrolabe = Object.freeze({ apiVersion: 1, ready });
  window.addEventListener("pagehide", close, { once: true });
  window.parent.postMessage({ type: "astrolabe-connect", token: "__NONCE__" }, "*", [channel.port2]);
})();
