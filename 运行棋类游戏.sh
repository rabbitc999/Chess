#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
echo "=============================="
echo "     棋类对战 一键启动"
echo "     中国象棋 + 五子棋"
echo "=============================="
echo ""
node start.mjs "$@"
