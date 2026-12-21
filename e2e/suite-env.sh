#!/bin/zsh
# Helpers for running one browser suite against its own fresh Core and a no-HMR Vite (other work may edit the tree):
#   e2e/suite-env.sh core <name> <port> [VAR=val ...]   a fresh Core on the dind, data $E2E_DIR/<name>
#   e2e/suite-env.sh vite <name> <coreport> <uiport>    Vite without hot reload or file watching, pointed at that Core
#   e2e/suite-env.sh stop <name>                        stops that suite's Core, Vite and reach stand-in (their recorded pids only)
# Logs and pids go to $E2E_DIR (default /tmp/vigil-e2e). Each suite's header says its ports, seed and credentials.
repo=${0:A:h:h}
dir=${E2E_DIR:-/tmp/vigil-e2e}
mkdir -p $dir
case $1 in
  core)
    name=$2; port=$3; shift 3
    rm -rf "$dir/$name"; mkdir -p "$dir/$name"
    cd $repo
    # Diagnostics' reach probe asks a local stand-in (e2e/reach-standin.mjs, on a free port), never github.com or
    # Docker Hub, unless VIGIL_REACH_PROBE_URL is given (exported, or as VAR=val)
    probe=${VIGIL_REACH_PROBE_URL:-}
    if [[ -z $probe && "$*" != *VIGIL_REACH_PROBE_URL=* ]]; then
      rm -f $dir/$name-reach.port
      nohup node e2e/reach-standin.mjs $dir/$name-reach.port > $dir/$name-reach.log 2>&1 &
      echo $! > $dir/$name-reach.pid
      for i in {1..40}; do [[ -s $dir/$name-reach.port ]] && break; sleep 0.1; done
      [[ -s $dir/$name-reach.port ]] || { echo "the reach stand-in for $name did not start"; exit 1; }
      probe=http://127.0.0.1:$(cat $dir/$name-reach.port)
    fi
    # never this machine's own msb or ~/.microsandbox: no msb unless VIGIL_MSB_BIN is given (exported, or as VAR=val),
    # and msb's home inside the suite's data dir (the agent makes it 0700 when it starts)
    env DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_DATA_DIR=$dir/$name VIGIL_PORT=$port VIGIL_MONITORING_INTERVAL_S=3 \
      VIGIL_MSB_BIN=${VIGIL_MSB_BIN:-/nonexistent/msb} MSB_HOME=$dir/$name/msb ${probe:+VIGIL_REACH_PROBE_URL=$probe} "$@" \
      nohup node packages/core/src/main.ts > $dir/$name-core.log 2>&1 &
    echo $! > $dir/$name-core.pid
    for i in {1..60}; do curl -s -o /dev/null localhost:$port/ && { echo "core $name on $port"; exit 0; }; sleep 0.5; done
    echo "core $name did not come up"; tail -20 $dir/$name-core.log; exit 1 ;;
  vite)
    name=$2; cport=$3; uport=$4
    cd $repo/packages/web
    VIGIL_CORE=http://localhost:$cport nohup npx vite --config ../../e2e/vite-static.config.mjs --port $uport --strictPort > $dir/$name-vite.log 2>&1 &
    echo $! > $dir/$name-vite.pid
    for i in {1..60}; do curl -s -o /dev/null localhost:$uport/ && { echo "vite $name on $uport"; exit 0; }; sleep 0.5; done
    echo "vite $name did not come up"; tail -20 $dir/$name-vite.log; exit 1 ;;
  stop)
    for k in core vite reach; do
      f=$dir/$2-$k.pid; [[ -f $f ]] || continue
      p=$(cat $f); pkill -TERM -P $p 2>/dev/null; kill -TERM $p 2>/dev/null; sleep 1; pkill -KILL -P $p 2>/dev/null; kill -KILL $p 2>/dev/null
      echo "stopped $2 $k"; rm -f $f
    done ;;
  *) echo "usage: suite-env.sh core|vite|stop …"; exit 2 ;;
esac
