/**
 * Faylni imzolangan URL'ga `PUT` qiladi (XHR — `fetch` yuklash progressini bermaydi). `Content-Type` va hajm imzoga kiradi:
 * `headers` aynan serverdan kelgan bo'lishi shart. Xatoda `Error` tashlanadi (CORS/tarmoq/4xx-5xx — matn tushunarli).
 */
export function putWithProgress(opts: { url: string; file: Blob; headers: Record<string, string>; onProgress?: (fraction: number) => void; signal?: AbortSignal }): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", opts.url);
    for (const [name, value] of Object.entries(opts.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) opts.onProgress?.(Math.min(1, event.loaded / event.total));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        opts.onProgress?.(1);
        resolve();
      } else if (xhr.status === 403) {
        reject(new Error("Saqlash xizmati yuklashni rad etdi (havola muddati tugagan yoki fayl e'lon qilingandan farq qiladi). Qaytadan urinib ko'ring."));
      } else {
        reject(new Error(`Yuklash muvaffaqiyatsiz tugadi (HTTP ${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Yuklab bo'lmadi: tarmoq xatosi yoki saqlash bucket'ida CORS qoidasi yo'q (docs/video.md)"));
    xhr.onabort = () => reject(new Error("Yuklash bekor qilindi"));
    if (opts.signal) {
      if (opts.signal.aborted) {
        xhr.abort();
        return;
      }
      opts.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.send(opts.file);
  });
}
