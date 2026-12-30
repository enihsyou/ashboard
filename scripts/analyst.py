"""Read a frozen ashboard task or submit its JSON report without printing tokens."""

import argparse
import json
import os
import re
import sys
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """拒绝自动跟随重定向，避免把任务凭据转发给其他地址。"""
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["claim", "report"])
    parser.add_argument("task_id")
    args = parser.parse_args()
    if not re.fullmatch("[0-9a-f]{32}", args.task_id):
        parser.error("invalid task ID")
    base = os.environ["ASHBOARD_URL"].rstrip("/")
    key = os.environ["ASHBOARD_ANALYST_KEY"]
    url = f"{base}/api/analysis/tasks/{args.task_id}"
    client = build_opener(NoRedirect())
    claim = Request(
        url + "/claim", method="POST", headers={"Authorization": f"Bearer {key}"}
    )
    with client.open(claim, timeout=30) as result:
        if args.action == "claim":
            sys.stdout.buffer.write(result.read())
            return
        token = result.headers["X-Report-Token"]
    report = Request(
        url + "/report",
        method="PUT",
        data=sys.stdin.buffer.read(),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )
    with client.open(report, timeout=30) as result:
        print(json.load(result)["state"])


if __name__ == "__main__":
    try:
        main()
    except HTTPError as exc:
        sys.exit(f"analysis HTTP {exc.code}: {exc.read().decode()}")
