"""Validate the proposed Git message or a range of committed messages."""

import argparse
import subprocess
import sys
from pathlib import Path

SCOPES = {
    scope.casefold()
    for line in Path(__file__)
    .with_name("commit_scopes.txt")
    .read_text(encoding="utf-8")
    .splitlines()
    for scope in line.split("|")
}
LIMIT = 128


def errors(message: str) -> list[str]:
    """收集提交消息的格式问题，跳过 Git 自动生成的合并、回退和变基标题。"""
    title, *body = message.splitlines() or [""]
    if title.startswith(("Merge ", 'Revert "', "fixup! ", "squash! ", "amend! ")):
        return []

    problems = []
    scope, separator, summary = title.partition(": ")
    if not separator or not scope or not summary.strip() or summary != summary.strip():
        problems.append(
            "请用「模块: 具体改动」，英文冒号后留一个空格，改动描述不能为空"
        )
    elif scope.casefold() not in SCOPES:
        problems.append(f"未知模块「{scope}」，请查阅或补充 scripts/commit_scopes.txt")
    if len(title) > LIMIT:
        problems.append(
            f"标题有 {len(title)} 个字符，上限为 {LIMIT}，请保留关键改动并精简重复表述"
        )
    if title.endswith(("。", ".", "！", "!", "？", "?")):
        problems.append("标题末尾不加句号、问号或感叹号")
    if body and body[0].strip():
        problems.append("标题与正文之间请空一行")
    return problems


def check(label: str, message: str) -> bool:
    problems = errors(message)
    if not problems:
        return True
    title = message.partition("\n")[0]
    print(f"{label} 提交消息不符合规范：{title}", file=sys.stderr)
    for problem in problems:
        print(f"  - {problem}", file=sys.stderr)
    print(
        "示例：行情时钟: 按交易时段累计行情延迟，验证午休、跨周与半日市的两分钟边界",
        file=sys.stderr,
    )
    return False


def main() -> bool:
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("file", nargs="?", type=Path)
    source.add_argument("--range", dest="revisions")
    args = parser.parse_args()
    if args.file:
        message = subprocess.check_output(
            ["git", "stripspace", "--strip-comments"], input=args.file.read_bytes()
        ).decode()
        if check("本次", message):
            return True
        print("暂存内容已保留，请修正消息后重新执行 git ai-commit。", file=sys.stderr)
        return False

    log = subprocess.check_output(
        ["git", "log", "--no-merges", "-z", "--format=%h%n%B", args.revisions, "--"]
    ).decode()
    valid = True
    for entry in log.rstrip("\0").split("\0"):
        if entry:
            sha, _, message = entry.partition("\n")
            valid &= check(sha, message)
    return valid


if __name__ == "__main__":
    sys.exit(0 if main() else 1)
