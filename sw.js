const CACHE_NAME = "rad-monitor-v1";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./manifest.json"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener("fetch", (e) => {
  // Luôn lấy dữ liệu API mới từ mạng, chỉ dùng bộ nhớ đệm cho tệp giao diện
  if (e.request.url.includes("amazonaws.com")) return;
  e.respondWith(caches.match(e.request).then((res) => res || fetch(e.request)));
});