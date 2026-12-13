import json
import time
from urllib.parse import quote, urljoin

import requests

AUTH = "https://auth.spike.test"
USER = "spiketest"
PASSWORD = "spike-test-pass-1"
TOKEN = "spike-bootstrap-token-0123456789abcdef"


def set_password():
    headers = {"Authorization": f"Bearer {TOKEN}"}
    users = requests.get(
        f"{AUTH}/api/v3/core/users/", params={"username": USER}, headers=headers, timeout=20
    ).json()
    pk = users["results"][0]["pk"]
    resp = requests.post(
        f"{AUTH}/api/v3/core/users/{pk}/set_password/",
        json={"password": PASSWORD},
        headers=headers,
        timeout=20,
    )
    return resp.status_code


def follow(session, url, limit=12, trace=None):
    for _ in range(limit):
        resp = session.get(url, allow_redirects=False, timeout=30)
        if trace is not None:
            trace.append((resp.status_code, url))
        if resp.status_code in (301, 302, 303, 307, 308):
            url = urljoin(url, resp.headers["location"])
            continue
        return resp, url
    raise RuntimeError("too many redirects")


def login(session, authorize_url, trace=None):
    resp = session.get(authorize_url, allow_redirects=False, timeout=30)
    if trace is not None:
        trace.append((resp.status_code, authorize_url))
    flow_url = urljoin(authorize_url, resp.headers["location"])
    resp = session.get(flow_url, allow_redirects=False, timeout=30)
    if trace is not None:
        trace.append((resp.status_code, flow_url))
    query = flow_url.split("?", 1)[1] if "?" in flow_url else ""
    executor = f"{AUTH}/api/v3/flows/executor/default-authentication-flow/?query={quote(query)}"
    challenge = session.get(executor, timeout=30).json()
    for _ in range(6):
        component = challenge.get("component")
        if component == "ak-stage-identification":
            payload = {"uid_field": USER}
            if challenge.get("password_fields"):
                payload["password"] = PASSWORD
        elif component == "ak-stage-password":
            payload = {"password": PASSWORD}
        elif component == "xak-flow-redirect":
            return urljoin(AUTH, challenge["to"])
        else:
            raise RuntimeError(f"unexpected stage {component}: {json.dumps(challenge)[:300]}")
        challenge = session.post(executor, json=payload, timeout=30).json()
    raise RuntimeError("login did not complete")


def full_flow(app, path="/anything/x", trace=None):
    session = requests.Session()
    first = session.get(f"https://{app}{path}", allow_redirects=False, timeout=30)
    if trace is not None:
        trace.append((first.status_code, f"https://{app}{path}"))
    if first.status_code != 302:
        return session, first
    after_login = login(session, first.headers["location"], trace)
    resp, final = follow(session, after_login, trace=trace)
    return session, resp


def timed(session, url, count=20):
    samples = []
    resp = session.get(url, allow_redirects=False, timeout=30)
    for _ in range(count):
        start = time.perf_counter()
        resp = session.get(url, allow_redirects=False, timeout=30)
        samples.append((time.perf_counter() - start) * 1000)
    samples.sort()
    return resp.status_code, samples[len(samples) // 2], samples[-1]
