import time, requests
for url in ["https://wl-single.spike.test/anything/x", "https://wl-single.spike.test/anything/public", "https://wl-single.spike.test/outpost.goauthentik.io/ping", "https://wl-plain.spike.test/get"]:
    start = time.perf_counter()
    r = requests.get(url, allow_redirects=False, timeout=60)
    print(url.split("test")[1], r.status_code, round(time.perf_counter() - start, 2), "s", r.text[:50].replace("\n", " "))
