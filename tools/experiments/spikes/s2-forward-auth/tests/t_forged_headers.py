import requests, lib
lib.set_password()
forged = {"X-Authentik-Username": "admin", "X-Authentik-Groups": "authentik Admins", "X-Authentik-Email": "root@evil.test"}
r = requests.get("https://wl-single.spike.test/anything/public", headers=forged, timeout=30, allow_redirects=False)
print("skip path, forged headers ->", r.status_code, {k: v for k, v in r.json()["headers"].items() if k.lower().startswith("x-authentik")})
s, r0 = lib.full_flow("wl-domain.spike.test", "/anything/d")
r = s.get("https://wl-domain.spike.test/anything/d", headers=forged, timeout=30, allow_redirects=False)
print("domain route, authed, forged headers ->", r.status_code, {k: v for k, v in r.json()["headers"].items() if k.lower().startswith("x-authentik")})
r = requests.get("https://wl-single.spike.test/anything/x", headers=forged, timeout=30, allow_redirects=False)
print("single, unauthenticated, forged ->", r.status_code)
