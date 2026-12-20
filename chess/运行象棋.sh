#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
echo "=============================="
echo "       中国象棋 一键启动"
echo "=============================="
echo ""
node start.mjs "$@"
