#!/usr/bin/env python3
"""Read-only R2 downloader (GET only). Reads R2_* from content_engine/.env.local at run time; never prints them.
Usage: r2_get.py <samples.json> <dest dir>   (skips files already complete)"""
import datetime, hashlib, hmac, json, os, sys, urllib.parse, urllib.request

def env_file():
    """NEKTER_ENV_FILE if set, else the repo's .env.local, else ~/content_engine/.env.local (a worktree has none)."""
    here = os.path.dirname(os.path.abspath(__file__))
    for path in (os.environ.get("NEKTER_ENV_FILE"), os.path.join(here, "..", "..", ".env.local"),
                 os.path.expanduser("~/content_engine/.env.local")):
        if path and os.path.isfile(path):
            return path
    sys.exit("No .env.local found: set NEKTER_ENV_FILE.")

def env():
    out = {}
    for line in open(env_file()):
        line = line.strip()
        if line.startswith("R2_") and "=" in line:
            k, v = line.split("=", 1)
            out[k] = v.strip().strip('"').strip("'")
    return out

def sign(key, msg): return hmac.new(key, msg.encode(), hashlib.sha256).digest()

def get(cfg, key, dest):
    host = f"{cfg['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com"
    path = "/" + cfg["R2_BUCKET"] + "/" + urllib.parse.quote(key, safe="/-_.~")
    now = datetime.datetime.now(datetime.timezone.utc)
    amz, day = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
    ph = hashlib.sha256(b"").hexdigest()
    canon = f"GET\n{path}\n\nhost:{host}\nx-amz-content-sha256:{ph}\nx-amz-date:{amz}\n\nhost;x-amz-content-sha256;x-amz-date\n{ph}"
    scope = f"{day}/auto/s3/aws4_request"
    sts = f"AWS4-HMAC-SHA256\n{amz}\n{scope}\n" + hashlib.sha256(canon.encode()).hexdigest()
    k = sign(sign(sign(sign(("AWS4" + cfg["R2_SECRET_ACCESS_KEY"]).encode(), day), "auto"), "s3"), "aws4_request")
    sig = hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()
    auth = f"AWS4-HMAC-SHA256 Credential={cfg['R2_ACCESS_KEY_ID']}/{scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature={sig}"
    req = urllib.request.Request(f"https://{host}{path}", method="GET", headers={"x-amz-date": amz, "x-amz-content-sha256": ph, "Authorization": auth})
    tmp = dest + ".part"
    try:
        with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
            while True:
                b = r.read(1 << 20)
                if not b: break
                f.write(b)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"GET failed for {os.path.basename(dest)}: HTTP {e.code}")
    os.replace(tmp, dest)

def main():
    cfg = env()
    items = json.load(open(sys.argv[1])); dest = sys.argv[2]
    for it in items:
        sub = "ref" if it["kind"] == "ref" else ""
        name = f"{it['n']}_{it['kind']}_{it['short']}" + os.path.splitext(it["key"])[1].lower()
        p = os.path.join(dest, sub, name)
        if os.path.exists(p) and os.path.getsize(p) == it["bytes"]:
            print("have", name); continue
        get(cfg, it["key"], p)
        ok = os.path.getsize(p) == it["bytes"]
        print("got ", name, os.path.getsize(p), "OK" if ok else f"SIZE MISMATCH (db {it['bytes']})", flush=True)

if __name__ == "__main__": main()
