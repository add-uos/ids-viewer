#!/usr/bin/env bash
#
# ids-viewer.sh — IDS Viewer 服务管理脚本
#
# 用法:
#   ./ids-viewer.sh start    启动（后台）
#   ./ids-viewer.sh stop     停止
#   ./ids-viewer.sh restart  重启
#   ./ids-viewer.sh status   查看状态
#   ./ids-viewer.sh logs     跟踪日志（Ctrl+C 退出）
#   ./ids-viewer.sh fg       前台运行（Ctrl+C 停止）
#
# 环境变量（可选）:
#   PORT   监听端口，默认 3000
#   NODE   node 可执行文件路径，默认 PATH 中的 node
#
set -euo pipefail

# ---------- 配置 ----------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$SCRIPT_DIR"
SERVER_JS="$APP_DIR/server.js"
PID_FILE="$APP_DIR/.ids-viewer.pid"
LOG_FILE="$APP_DIR/.ids-viewer.log"

PORT="${PORT:-3000}"
NODE_BIN="${NODE:-node}"
HOST="127.0.0.1"

# 颜色（非 TTY 时关闭）
if [ -t 1 ]; then
  C_GREEN='\033[0;32m'; C_RED='\033[0;31m'; C_YELLOW='\033[0;33m'
  C_CYAN='\033[0;36m'; C_DIM='\033[2m'; C_OFF='\033[0m'
else
  C_GREEN=''; C_RED=''; C_YELLOW=''; C_CYAN=''; C_DIM=''; C_OFF=''
fi

log()   { printf "${C_CYAN}[ids-viewer]${C_OFF} %s\n" "$*"; }
ok()    { printf "${C_GREEN}[ids-viewer]${C_OFF} %s\n" "$*"; }
warn()  { printf "${C_YELLOW}[ids-viewer]${C_OFF} %s\n" "$*" >&2; }
die()   { printf "${C_RED}[ids-viewer]${C_OFF} %s\n" "$*" >&2; exit 1; }

# ---------- 辅助函数 ----------
require_node() {
  command -v "$NODE_BIN" >/dev/null 2>&1 || die "未找到 node 可执行文件: $NODE_BIN（可用 NODE=... 指定）"
}

is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pid" ] || return 1
  if kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  # 进程不在了，清理失效的 pid 文件
  rm -f "$PID_FILE"
  return 1
}

current_pid() {
  [ -f "$PID_FILE" ] && cat "$PID_FILE" 2>/dev/null || true
}

# ---------- 命令 ----------
cmd_start() {
  require_node
  if is_running; then
    warn "已在运行 (PID $(current_pid))，端口 $PORT。如需重启请用 '$0 restart'。"
    return 0
  fi
  [ -f "$SERVER_JS" ] || die "找不到服务入口: $SERVER_JS"

  : > "$LOG_FILE"
  nohup "$NODE_BIN" "$SERVER_JS" >>"$LOG_FILE" 2>&1 &
  local pid=$!
  echo "$pid" > "$PID_FILE"

  # 等待端口就绪（最多 ~10s）
  log "启动中… (PID $pid, $HOST:$PORT)"
  local i
  for i in $(seq 1 50); do
    if kill -0 "$pid" 2>/dev/null; then
      if (echo > "/dev/tcp/$HOST/$PORT") 2>/dev/null; then
        ok "已启动 → http://localhost:$PORT"
        printf "${C_DIM}日志: %s${C_OFF}\n" "$LOG_FILE"
        return 0
      fi
    else
      die "进程意外退出，日志如下：\n$(tail -n 20 "$LOG_FILE" 2>/dev/null)"
    fi
    sleep 0.2
  done
  warn "进程在运行但端口尚未就绪，请检查日志：$LOG_FILE"
}

cmd_stop() {
  if ! is_running; then
    warn "未在运行。"
    rm -f "$PID_FILE"
    return 0
  fi
  local pid
  pid="$(current_pid)"
  log "停止中… (PID $pid)"
  kill "$pid" 2>/dev/null || true

  # 优雅等待
  local i
  for i in $(seq 1 25); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done

  # 仍未退出则强杀
  if kill -0 "$pid" 2>/dev/null; then
    warn "未响应，发送 SIGKILL…"
    kill -9 "$pid" 2>/dev/null || true
  fi

  # 兜底：清理可能残留的同端口进程
  if command -v fuser >/dev/null 2>&1; then
    fuser -k "$PORT/tcp" 2>/dev/null || true
  fi

  rm -f "$PID_FILE"
  ok "已停止。"
}

cmd_restart() {
  cmd_stop
  cmd_start
}

cmd_status() {
  if is_running; then
    local pid
    pid="$(current_pid)"
    local alive="存活"
    if (echo > "/dev/tcp/$HOST/$PORT") 2>/dev/null; then
      ok "运行中 (PID $pid) → http://localhost:$PORT  [${alive}]"
    else
      warn "进程存在 (PID $pid) 但端口 $PORT 未就绪"
    fi
  else
    warn "未运行。"
    exit 3
  fi
}

cmd_logs() {
  [ -f "$LOG_FILE" ] || die "日志文件不存在: $LOG_FILE"
  log "跟踪日志（Ctrl+C 退出）: $LOG_FILE"
  tail -n 50 -f "$LOG_FILE"
}

cmd_fg() {
  require_node
  is_running && warn "已有后台实例 (PID $(current_pid))，将以前台再起一个（端口可能冲突）。"
  [ -f "$SERVER_JS" ] || die "找不到服务入口: $SERVER_JS"
  PORT="$PORT" exec "$NODE_BIN" "$SERVER_JS"
}

usage() {
  cat <<EOF
IDS Viewer 服务管理脚本

用法: $0 <命令>

命令:
  start     后台启动服务
  stop      停止服务
  restart   重启服务
  status    查看运行状态
  logs      跟踪日志（Ctrl+C 退出）
  fg        前台运行（Ctrl+C 停止）
  help      显示本帮助

环境变量:
  PORT      监听端口 (默认 3000)
  NODE      node 路径   (默认 PATH 中的 node)
EOF
}

# ---------- 入口 ----------
case "${1:-help}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  status)  cmd_status ;;
  logs)    cmd_logs ;;
  fg)      cmd_fg ;;
  help|-h|--help) usage ;;
  *) die "未知命令: $1（用 '$0 help' 查看用法）" ;;
esac
