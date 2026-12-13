import lib
import requests

lib.set_password()


def show(title, value):
    print(f"{title}: {value}")


trace = []
single, resp = lib.full_flow("wl-single.spike.test", "/anything/x", trace)
show("single login", resp.status_code)

skip = requests.get("https://wl-single.spike.test/anything/public", allow_redirects=False, timeout=30)
show("skipPathRegex unauthenticated /anything/public", skip.status_code)
nonskip = requests.get("https://wl-single.spike.test/anything/publicx", allow_redirects=False, timeout=30)
show("skipPathRegex near-miss /anything/publicx", nonskip.status_code)

ping = requests.get("https://wl-single.spike.test/outpost.goauthentik.io/ping", allow_redirects=False, timeout=30)
show("outpost path unauthenticated", f"{ping.status_code} {ping.headers.get('server')} {ping.text[:60]!r}")

dom_trace = []
domain_session, dresp = lib.full_flow("wl-domain.spike.test", "/anything/d", dom_trace)
for step in dom_trace:
    show("domain step", f"{step[0]} {step[1][:110]}")
show("domain final", dresp.status_code)
other = domain_session.get("https://wl-other.spike.test/anything/o", allow_redirects=False, timeout=30)
show("domain SSO to second host (same session)", other.status_code)
cookies = [(c.name, c.domain) for c in domain_session.cookies if "proxy" in c.name]
show("domain cookies", cookies)
single_cookies = [(c.name, c.domain) for c in single.cookies if "proxy" in c.name]
show("single cookies", single_cookies)
cross = single.get("https://wl-domain.spike.test/anything/d", allow_redirects=False, timeout=30)
show("single-mode session on domain host", cross.status_code)

plain = requests.Session()
show("plain latency (median ms, max ms)", lib.timed(plain, "https://wl-plain.spike.test/get", 40)[1:])
authed = lib.timed(single, "https://wl-single.spike.test/get", 40)
show("single authed latency (status, median ms, max ms)", authed)
dauthed = lib.timed(domain_session, "https://wl-domain.spike.test/get", 40)
show("domain authed latency (status, median ms, max ms)", dauthed)
unauth = lib.timed(requests.Session(), "https://wl-single.spike.test/get", 20)
show("unauthenticated 302 latency", unauth)
