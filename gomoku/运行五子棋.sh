#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
echo "=============================="
echo "       五子棋 一键启动"
echo "=============================="
echo ""
node start.mjs "$@"
