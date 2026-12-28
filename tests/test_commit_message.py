import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from scripts.check_commit_message import errors

ROOT = Path(__file__).resolve().parents[1]


class CommitMessageTests(unittest.TestCase):
    def test_limit_counts_unicode_and_includes_scope(self):
        title = "Git: " + "字" * 123
        self.assertFalse(errors(title))
        self.assertTrue(errors(title + "a"))
        self.assertFalse(errors("Charts: Keep labels inside the plot\n\nCloses #42"))
        self.assertFalse(errors("日 K: 支持按需读取最近行情"))

    def test_reject_malformed_messages(self):
        for message in (
            "",
            "feat(charts): resize",
            "未登记: 更新",
            "图表：更新",
            "图表:  更新",
            "图表: ",
            "图表: 更新。",
            "图表: 更新\n说明",
        ):
            with self.subTest(message=message):
                self.assertTrue(errors(message))

    def test_git_generated_subjects(self):
        for title in (
            'Revert "legacy title"',
            "Merge branch 'topic'",
            "fixup! old",
            "squash! old",
            "amend! old",
        ):
            with self.subTest(title=title):
                self.assertFalse(errors(title))

    def test_hook_rejects_then_accepts_same_index(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            for file in (
                ".githooks/commit-msg",
                "scripts/check_commit_message.py",
                "scripts/commit_scopes.txt",
            ):
                (repo / file).parent.mkdir(exist_ok=True)
                shutil.copy(ROOT / file, repo / file)

            def git(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
                return subprocess.run(
                    [
                        "git",
                        "-c",
                        "user.name=Test",
                        "-c",
                        "user.email=test@example.org",
                        "-c",
                        "commit.gpgSign=false",
                        "-c",
                        "core.hooksPath=.githooks",
                        *args,
                    ],
                    cwd=repo,
                    capture_output=True,
                    text=True,
                    check=check,
                )

            git("init", "-q")
            git("add", "scripts")
            tree = git("write-tree").stdout
            rejected = git("commit", "-m", "缺少模块", check=False)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn("模块: 具体改动", rejected.stderr)
            self.assertNotEqual(
                git("rev-parse", "--verify", "HEAD", check=False).returncode, 0
            )
            git("commit", "-m", "Git: 校验提交标题")
            self.assertEqual(git("rev-parse", "HEAD^{tree}").stdout, tree)
