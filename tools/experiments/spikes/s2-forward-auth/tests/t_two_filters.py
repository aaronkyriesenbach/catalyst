import requests, lib
lib.set_password()
s, r = lib.full_flow("wl-domain.spike.test", "/anything/d")
print("domain login", r.status_code)
for host in ["wl-two", "wl-tworev"]:
    anon = requests.get(f"https://{host}.spike.test/anything/o", allow_redirects=False, timeout=30)
    authed = s.get(f"https://{host}.spike.test/anything/o", allow_redirects=False, timeout=30)
    print(host, "anon", anon.status_code, anon.headers.get("location", "")[:60], "| authed", authed.status_code)
