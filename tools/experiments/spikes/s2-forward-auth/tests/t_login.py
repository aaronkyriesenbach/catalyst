import lib

print("set_password", lib.set_password())
trace = []
session, resp = lib.full_flow("wl-single.spike.test", "/anything/x", trace)
for step in trace:
    print(step[0], step[1][:150])
print("final", resp.status_code)
headers = resp.json()["headers"] if resp.headers.get("content-type", "").startswith("application/json") else {}
for key, value in headers.items():
    if key.lower().startswith("x-authentik"):
        print(key, str(value)[:120])
print("cookies", [c.name for c in session.cookies])
