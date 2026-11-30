"""Project registry helpers: stack detection from manifest files.

Only runs for projects the user explicitly marked as authorized, reads a fixed
allowlist of manifest files at the repository root (never recursing, never
following symlinks out of the repo) and caps the bytes read.
"""
from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

MANIFESTS = ["package.json", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml", "composer.json",
             "Gemfile", "pom.xml", "build.gradle", "build.gradle.kts", "pubspec.yaml", "Dockerfile",
             "docker-compose.yml", "next.config.js", "next.config.mjs", "next.config.ts", "vite.config.ts",
             "tailwind.config.js", "tailwind.config.ts", "wrangler.toml", "vercel.json", "netlify.toml",
             "firebase.json", "supabase/config.toml", "tsconfig.json", "CLAUDE.md"]
MAX_BYTES = 200_000

JS_DEPS = {"next": "Next.js", "react": "React", "vue": "Vue", "svelte": "Svelte", "@angular/core": "Angular",
           "express": "Express", "fastify": "Fastify", "tailwindcss": "Tailwind CSS", "prisma": "Prisma",
           "@prisma/client": "Prisma", "drizzle-orm": "Drizzle", "@supabase/supabase-js": "Supabase",
           "firebase": "Firebase", "stripe": "Stripe", "electron": "Electron", "vite": "Vite",
           "react-native": "React Native", "expo": "Expo", "three": "Three.js", "phaser": "Phaser",
           "@anthropic-ai/sdk": "Anthropic SDK", "openai": "OpenAI SDK", "mongoose": "MongoDB",
           "pg": "PostgreSQL", "mysql2": "MySQL", "better-sqlite3": "SQLite", "jest": "Jest", "vitest": "Vitest",
           "@playwright/test": "Playwright", "astro": "Astro", "@remix-run/react": "Remix", "hono": "Hono"}
PY_DEPS = {"django": "Django", "flask": "Flask", "fastapi": "FastAPI", "sqlalchemy": "SQLAlchemy",
           "pandas": "pandas", "numpy": "NumPy", "torch": "PyTorch", "tensorflow": "TensorFlow",
           "anthropic": "Anthropic SDK", "openai": "OpenAI SDK", "langchain": "LangChain", "pytest": "pytest",
           "streamlit": "Streamlit", "pydantic": "Pydantic", "celery": "Celery", "pygame": "Pygame"}


class ScanError(Exception):
    pass


def _read(root: Path, rel: str) -> str | None:
    p = (root / rel)
    try:
        if p.is_symlink() or not p.is_file():
            return None
        if root not in p.resolve().parents:
            return None
        with open(p, "rb") as f:
            return f.read(MAX_BYTES).decode("utf-8", errors="ignore")
    except OSError:
        return None


def detect_stack(repo_path: str) -> list[str]:
    root = Path(repo_path).expanduser()
    if not root.is_dir():
        raise ScanError(f"Repository path does not exist: {repo_path}")
    root = root.resolve()
    stack: list[str] = []

    def add(x: str) -> None:
        if x not in stack:
            stack.append(x)

    files = {m: _read(root, m) for m in MANIFESTS}
    if files["package.json"]:
        add("Node.js")
        try:
            pkg = json.loads(files["package.json"])
            deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
            if "typescript" in deps or files["tsconfig.json"]:
                add("TypeScript")
            else:
                add("JavaScript")
            for k, v in JS_DEPS.items():
                if k in deps:
                    add(v)
        except ValueError:
            pass
    py_text = ""
    if files["pyproject.toml"]:
        add("Python")
        try:
            data = tomllib.loads(files["pyproject.toml"])
            deps = data.get("project", {}).get("dependencies", []) + list(data.get("tool", {}).get("poetry", {}).get("dependencies", {}).keys())
            py_text += "\n".join(map(str, deps))
        except tomllib.TOMLDecodeError:
            pass
    if files["requirements.txt"]:
        add("Python")
        py_text += "\n" + files["requirements.txt"]
    for k, v in PY_DEPS.items():
        if re.search(rf"(?im)^\s*['\"]?{re.escape(k)}\b", py_text):
            add(v)
    simple = {"go.mod": "Go", "Cargo.toml": "Rust", "composer.json": "PHP", "Gemfile": "Ruby", "pom.xml": "Java",
              "build.gradle": "JVM (Gradle)", "build.gradle.kts": "Kotlin", "pubspec.yaml": "Flutter/Dart",
              "Dockerfile": "Docker", "docker-compose.yml": "Docker Compose", "wrangler.toml": "Cloudflare Workers",
              "vercel.json": "Vercel", "netlify.toml": "Netlify", "firebase.json": "Firebase",
              "supabase/config.toml": "Supabase"}
    for f, label in simple.items():
        if files.get(f):
            add(label)
    if any(files.get(f) for f in ("tailwind.config.js", "tailwind.config.ts")):
        add("Tailwind CSS")
    if not stack:
        exts = {p.suffix.lower() for p in list(root.iterdir())[:300] if p.is_file()}
        for ext, label in ((".html", "HTML"), (".css", "CSS"), (".js", "JavaScript"), (".py", "Python"),
                           (".cs", "C#"), (".gd", "Godot"), (".java", "Java")):
            if ext in exts:
                add(label)
    return stack
