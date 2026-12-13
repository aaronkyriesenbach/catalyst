import lib
lib.set_password()
trace = []
try:
    s, r = lib.full_flow("wl-single.spike.test", "/anything/x", trace)
    print("final", r.status_code)
except Exception as e:
    print("error", e)
for t in trace:
    print(t[0], t[1][:120])
