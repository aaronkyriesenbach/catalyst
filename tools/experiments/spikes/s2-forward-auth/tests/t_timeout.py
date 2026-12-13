import time, requests
for path in ["/1/x", "/8/x", "/9.5/x", "/11/x", "/15/x"]:
    start = time.perf_counter()
    r = requests.get(f"https://wl-slow.spike.test{path}", allow_redirects=False, timeout=60)
    print(path, r.status_code, round(time.perf_counter() - start, 2), "s", r.text[:60].replace("\n", " "))
