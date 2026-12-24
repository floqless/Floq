#Requires -Version 5.1
<#
.SYNOPSIS
  Answers the open WSL questions (spikes S1 to S5) of docs/design/bundled-desktop-runtime.md on a real Windows PC.
.DESCRIPTION
  Creates temporary WSL distributions named floq-spike-*, tests them, removes them, and writes one JSON and one text
  report into the current folder. Runs as a normal user, never elevates, never installs anything, never runs
  "wsl --shutdown", never edits .wslconfig and never touches other distributions. See README.md.
.PARAMETER SkipImage
  Skips S3, and with it the 1.81 GB download of the published Floq runtime image.
#>
[CmdletBinding()]
param([switch]$SkipImage)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes Invoke-WebRequest very slow in 5.1
$ScriptVersion = 1

# ---------------------------------------------------------------------------------------------------------------------
# Pinned inputs. Each SHA-256 comes from the publisher (see README.md) and is checked before the file is used.
# ---------------------------------------------------------------------------------------------------------------------
$AlpineUrl = 'https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz'
$AlpineSha = 'b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53'
$DebianUrl = 'https://raw.githubusercontent.com/debuerreotype/docker-debian-artifacts/c09b102c080f97f57f37deb015a3c4d037779ab6/bookworm/slim/rootfs.tar.xz'
$DebianSha = '87e35750433b6e443c67719ccd1a19a4348d0df6a09871ccb0290a855e5c2049'
$CraneUrl  = 'https://github.com/google/go-containerregistry/releases/download/v0.22.1/go-containerregistry_Linux_x86_64.tar.gz'
$CraneSha  = '0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0'
$ImageRef  = 'ghcr.io/floqless/floq-runtime@sha256:5e16114de2f95b627b83eb9bd75f0f54ec61bc896470b547948bd96973e7f70c'

$MinWsl = [version]'2.5.0'
$AllowedNames = @('floq-spike-data', 'floq-spike-sys', 'floq-spike-hold', 'floq-spike-ctl', 'floq-spike-xz', 'floq-spike-rt')

# ---------------------------------------------------------------------------------------------------------------------
# Linux side. Every script reaches Linux as base64 with LF line endings (see Invoke-DistroScript).
# Output protocol, one per line:  R|name|pass or fail|reason   and   V|name|value
# ---------------------------------------------------------------------------------------------------------------------
$ShDataUp = @'
# floq-spike-data: publish a directory of this distribution under /mnt/wsl. $1 = phase
S=/srv/floq-spike-data; M=/mnt/wsl/floq-spike-data; ph=$1
n=0
while mountpoint -q "$M"; do
  n=$((n + 1)); [ "$n" -le 5 ] || { echo "R|publish|fail|old mount could not be removed"; exit 0; }
  umount "$M" 2>/dev/null || umount -l "$M" 2>/dev/null
done
echo "V|stale_mounts_removed|$n"
mkdir -p "$S" "$M" && chmod 0777 "$S" || { echo "R|publish|fail|mkdir failed"; exit 0; }
if ! e=$(mount --bind "$S" "$M" 2>&1); then echo "R|publish|fail|mount --bind: $e"; exit 0; fi
printf 'data-%s\n' "$ph" > "$S/from-data-$ph"
chown 20001:20001 "$S/from-data-$ph"; chmod 0640 "$S/from-data-$ph"
sync
echo "R|publish|pass|"
'@

$ShSysCheck = @'
# floq-spike-sys: use the published directory. $1 = phase, other arguments = phases whose files must be readable
M=/mnt/wsl/floq-spike-data; ph=$1; shift
t=$(awk -v m="$M" '$2 == m { t = $3 } END { print t }' /proc/mounts)
echo "V|fs_type|$t"
case "$t" in
  '') echo "R|mount|fail|the directory is not a mount in this distribution"; exit 0 ;;
  tmpfs) echo "R|mount|fail|the directory is plain tmpfs, not the data distribution"; exit 0 ;;
  *) echo "R|mount|pass|" ;;
esac
r=pass; o=pass
for p in "$@"; do
  [ "$(cat "$M/from-data-$p" 2>/dev/null)" = "data-$p" ] || r=fail
  [ "$(stat -c '%u:%g:%a' "$M/from-data-$p" 2>/dev/null)" = "20001:20001:640" ] || o=fail
done
echo "R|read|$r|files written by the data distribution"
if printf 'sys-%s\n' "$ph" > "$M/from-sys-$ph" && [ "$(cat "$M/from-sys-$ph")" = "sys-$ph" ]; then
  echo "R|write|pass|"
else
  echo "R|write|fail|write or read back failed"
fi
chown 20002:20003 "$M/from-sys-$ph" && chmod 0604 "$M/from-sys-$ph" || o=fail
echo "R|owner|$o|uid, gid and mode seen from the other distribution"
if dd if=/dev/zero of="$M/fsync-$ph" bs=64k count=16 conv=fsync 2>/dev/null && fsync "$M/fsync-$ph"; then
  echo "R|fsync|pass|"
else
  echo "R|fsync|fail|fsync returned an error"
fi
'@

$ShDataVerify = @'
# floq-spike-data: files written by sys must be in this distribution's own directory. $1 = phase
S=/srv/floq-spike-data; ph=$1
if [ "$(cat "$S/from-sys-$ph" 2>/dev/null)" = "sys-$ph" ]; then echo "R|seen|pass|"; else echo "R|seen|fail|data does not see what sys wrote"; fi
if [ "$(stat -c '%u:%g:%a' "$S/from-sys-$ph" 2>/dev/null)" = "20002:20003:604" ]; then echo "R|owner|pass|"; else echo "R|owner|fail|uid, gid or mode changed"; fi
'@

$ShPeek = @'
# floq-spike-sys: what is left of the mount while the data distribution is stopped
M=/mnt/wsl/floq-spike-data
if mountpoint -q "$M"; then echo "V|mount_visible|true"; else echo "V|mount_visible|false"; fi
if [ -r "$M/from-data-first" ] && cat "$M/from-data-first" >/dev/null 2>&1; then echo "V|files_readable|true"; else echo "V|files_readable|false"; fi
'@

$ShLockHold = @'
M=/mnt/wsl/floq-spike-data
rm -f "$M/lock-held"
exec flock -x "$M/lock" /bin/sh -c ': > /mnt/wsl/floq-spike-data/lock-held; sleep 25'
'@

$ShLockTest = @'
S=/srv/floq-spike-data
i=0; while [ ! -e "$S/lock-held" ]; do i=$((i + 1)); [ "$i" -le 15 ] || { echo "R|flock|fail|the other distribution never got the lock"; exit 0; }; sleep 1; done
if flock -n -x "$S/lock" true; then echo "R|flock|fail|both distributions held the exclusive lock"; exit 0; fi
i=0; while ! flock -n -x "$S/lock" true; do i=$((i + 1)); [ "$i" -le 45 ] || { echo "R|flock|fail|lock was not released"; exit 0; }; sleep 1; done
echo "R|flock|pass|"
'@

$ShUnpublish = @'
M=/mnt/wsl/floq-spike-data
n=0
while mountpoint -q "$M" && [ "$n" -lt 5 ]; do n=$((n + 1)); umount "$M" 2>/dev/null || umount -l "$M" 2>/dev/null; done
[ ! -d "$M" ] || rmdir "$M" 2>/dev/null
if [ -e "$M" ]; then echo "R|unpublish|fail|leftover directory in /mnt/wsl"; else echo "R|unpublish|pass|"; fi
'@

$ShInfo = @'
echo "V|kernel|$(uname -r)"
m=$(wslinfo --networking-mode 2>/dev/null | tr -d '\r\n')
echo "V|networking|$m"
'@

$ShFree = @'
free -m | awk '/^Mem:/ { print "V|total_mb|" $2; print "V|used_mb|" $3; print "V|available_mb|" $7 }'
'@

$ShCraneSetup = @'
# $1 = url, $2 = sha256
cd /root || exit 1
wget -q -T 60 -O crane.tgz "$1" || { echo "R|crane|fail|download failed"; exit 0; }
echo "$2  crane.tgz" | sha256sum -c - >/dev/null 2>&1 || { rm -f crane.tgz; echo "R|crane|fail|checksum mismatch, file deleted"; exit 0; }
tar -xzf crane.tgz -C /usr/local/bin crane && chmod 755 /usr/local/bin/crane || { echo "R|crane|fail|unpack failed"; exit 0; }
echo "R|crane|pass|"
'@

$ShExport = @'
# The tar goes to stdout, so nothing else may be printed there.
HOME=/root; export HOME
exec /usr/local/bin/crane export "$1" -
'@

$ShProbes = @'
# Runs in the imported runtime image as root. Mirrors runtime/src/netns.ts and runtime/src/shard.ts.
U=20001
GW=10.255.255.1; ADDR=10.255.255.2; DNS=10.255.254.53
RP=28787; XP=28788
NS=/run/floq/netns/probe
META=/var/lib/floq/shards/meta; CIPHER=/var/lib/floq/shards/cipher/$U; HOMEDIR=/mnt/floq/$U
LOG=/tmp/floq-spike-err; PASTA=; L1=; L2=; MOUNTED=0
last() { tail -n 2 "$LOG" 2>/dev/null | tr '|\r\n' '   ' | cut -c1-220; }
finish() {
  [ -z "$PASTA" ] || kill "$PASTA" 2>/dev/null
  [ -z "$L1" ] || kill "$L1" 2>/dev/null
  [ -z "$L2" ] || kill "$L2" 2>/dev/null
  umount "$NS" 2>/dev/null
  [ "$MOUNTED" = 0 ] || fusermount3 -u "$HOMEDIR" 2>/dev/null || fusermount3 -u -z "$HOMEDIR" 2>/dev/null
}
trap finish EXIT
yn() { if [ -e "$1" ]; then echo true; else echo false; fi; }
echo "V|dev_net_tun|$(yn /dev/net/tun)"
echo "V|dev_fuse|$(yn /dev/fuse)"
if [ -r /proc/config.gz ]; then
  for k in TUN FUSE_FS NF_TABLES NF_TABLES_INET USER_NS NET_NS; do
    echo "V|kernel_$k|$(zcat /proc/config.gz | sed -n "s/^CONFIG_$k=//p")"
  done
fi
mkdir -p "$META" "$CIPHER" "$HOMEDIR" /run/floq/netns
chmod 700 /var/lib/floq/shards /var/lib/floq/shards/cipher "$META" "$CIPHER"; chmod 711 /mnt/floq

# --- gocryptfs (LinuxShardDriver.wake) ---
gocrypt() {
  [ -d /dev/shm ] || { echo "/dev/shm is missing" > "$LOG"; return 1; }
  pf=/dev/shm/floq-spike-pass
  ( umask 077; od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$pf" )
  gocryptfs -init -q -passfile "$pf" -scryptn 12 "$CIPHER" >/dev/null 2>"$LOG" || { rm -f "$pf"; return 1; }
  chown -R "$U:$U" "$CIPHER"
  timeout 30 gocryptfs -q -passfile "$pf" -allow_other -nosyslog "$CIPHER" "$HOMEDIR" >/dev/null 2>"$LOG" </dev/null; rc=$?
  rm -f "$pf"
  [ "$rc" = 0 ] || return 1
  MOUNTED=1
  setpriv --reuid=$U --regid=$U --clear-groups /bin/sh -c 'echo floq-plain-marker > "$1/plain-name" && cat "$1/plain-name"' sh "$HOMEDIR" 2>"$LOG" | grep -q '^floq-plain-marker$' || { echo "write or read as the user failed: $(last)" > "$LOG.2"; mv "$LOG.2" "$LOG"; return 1; }
  [ "$(stat -c %u "$HOMEDIR/plain-name")" = "$U" ] || { echo "wrong file owner" > "$LOG"; return 1; }
  if grep -rq floq-plain-marker "$CIPHER" || [ -e "$CIPHER/plain-name" ]; then echo "plaintext found in the encrypted directory" > "$LOG"; return 1; fi
}
if gocrypt; then echo "R|gocryptfs|pass|"; else echo "R|gocryptfs|fail|$(last)"; fi
if [ "$MOUNTED" = 0 ]; then
  # Keep the sandbox probe independent of the encrypted home.
  HOMEDIR=/var/lib/floq-spike-plain-home; mkdir -p "$HOMEDIR"; chown "$U:$U" "$HOMEDIR"
fi

# --- network namespace and nftables (NetnsManager.bringUp, nftRuleset) ---
NETOK=0
hosts=$(ip -o -4 addr show | sed -n 's/.* inet \([0-9.]*\)\/.*/\1/p' | grep -v '^127\.' | sort -u | sed 's/$/\/32/' | paste -sd, -)
: > "$NS"
if ! unshare --net="$NS" -- ip link set lo up 2>"$LOG"; then
  echo "R|netns_nft|fail|unshare: $(last)"
else
  {
    echo 'add table inet floq_egress'
    echo 'delete table inet floq_egress'
    echo 'table inet floq_egress {'
    echo '  chain output {'
    echo '    type filter hook output priority 0; policy drop;'
    echo '    oifname "lo" accept'
    echo '    meta nfproto ipv6 drop'
    echo "    ip daddr $DNS udp dport 53 accept"
    echo "    ip daddr $DNS tcp dport 53 accept"
    echo "    ip daddr $GW tcp dport $RP accept"
    echo "    ip daddr $GW drop"
    [ -z "$hosts" ] || echo "    ip daddr { $hosts } drop"
    echo '    ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 } drop'
    echo '    meta nfproto ipv4 accept'
    echo '  }'
    echo '}'
  } > /tmp/floq-spike.nft
  if nsenter --net="$NS" -- nft -f - < /tmp/floq-spike.nft 2>"$LOG" && nsenter --net="$NS" -- nft list table inet floq_egress >/dev/null 2>"$LOG"; then
    echo "R|netns_nft|pass|"
    NETOK=1
  else
    echo "R|netns_nft|fail|nft: $(last)"
  fi
fi

# --- pasta (pastaArgv), then one allowed and one blocked port on the gateway ---
if [ "$NETOK" = 1 ]; then
  /usr/local/bin/floq-pasta --foreground --quiet -4 --netns "$NS" --config-net --address "$ADDR" --netmask 30 --gateway "$GW" \
    -t none -u none -T none -U none --map-host-loopback "$GW" --dns-forward "$DNS" --no-dhcp --runas 0 >/dev/null 2>"$LOG" </dev/null &
  PASTA=$!
  NETOK=0; i=0
  while [ "$i" -lt 40 ]; do
    if nsenter --net="$NS" -- ip -4 -o addr show 2>/dev/null | grep -q "$ADDR"; then NETOK=1; break; fi
    kill -0 "$PASTA" 2>/dev/null || break
    i=$((i + 1)); sleep 0.15
  done
  if [ "$NETOK" = 0 ]; then
    echo "R|pasta|fail|the address was not configured: $(last)"
  else
    socat TCP-LISTEN:$RP,bind=127.0.0.1,fork,reuseaddr EXEC:'echo floq-ok' >/dev/null 2>&1 </dev/null & L1=$!
    socat TCP-LISTEN:$XP,bind=127.0.0.1,fork,reuseaddr EXEC:'echo floq-ok' >/dev/null 2>&1 </dev/null & L2=$!
    sleep 1
    direct=$(socat -T 5 -u TCP:127.0.0.1:$XP,connect-timeout=5 STDOUT 2>/dev/null </dev/null)
    ok=$(nsenter --net="$NS" -- socat -T 5 -u TCP:$GW:$RP,connect-timeout=5 STDOUT 2>/dev/null </dev/null)
    bad=$(nsenter --net="$NS" -- socat -T 5 -u TCP:$GW:$XP,connect-timeout=5 STDOUT 2>/dev/null </dev/null)
    if [ "$direct" != floq-ok ]; then echo "R|pasta|fail|the test listener did not start, so the firewall was not tested"
    elif [ "$ok" != floq-ok ]; then echo "R|pasta|fail|the runtime port is not reachable from the namespace"
    elif [ -n "$bad" ]; then echo "R|pasta|fail|a port that nftables must block is reachable"
    else echo "R|pasta|pass|"; fi
  fi
else
  echo "R|pasta|notrun|the network namespace or nftables failed first"
fi

# --- bubblewrap (LinuxShardDriver.sandboxLaunch) ---
printf 'nameserver %s\noptions edns0\n' "$DNS" > "$META/$U.netns-resolv.conf"
printf 'root:x:0:0:root:/root:/usr/sbin/nologin\nagent:x:%s:%s::/home/agent:/bin/bash\n' "$U" "$U" > "$META/$U.passwd"
printf 'root:x:0:\nagent:x:%s:\n' "$U" > "$META/$U.group"
chmod 644 "$META/$U".*
mkdir -p "$HOMEDIR/.floq/tmp"; chown "$U:$U" "$HOMEDIR/.floq" "$HOMEDIR/.floq/tmp"; chmod 1777 "$HOMEDIR/.floq/tmp"
cat > "$HOMEDIR/probe.sh" <<'EOF'
bad=
[ "$(id -u)" = 20001 ] || bad="$bad uid"
grep -q '^CapBnd:[^0-9a-f]*0000000000000000$' /proc/self/status || bad="$bad capabilities"
grep -q '^NoNewPrivs:[^0-9]*1$' /proc/self/status || bad="$bad no_new_privs"
echo hi > /home/agent/w && [ "$(cat /home/agent/w)" = hi ] || bad="$bad home"
echo hi > /tmp/w || bad="$bad tmp"
[ ! -e /mnt/wsl ] && [ ! -e /mnt/c ] || bad="$bad host_mounts_visible"
if touch /usr/floq-spike 2>/dev/null; then bad="$bad usr_writable"; fi
[ -z "$bad" ] && echo SANDBOX-OK || echo "SANDBOX-BAD$bad"
EOF
chown "$U:$U" "$HOMEDIR/probe.sh"; chmod 644 "$HOMEDIR/probe.sh"
sandbox() {
  # $1 = resolv.conf to bind, $2 = 1 to join the namespace, the rest = command
  resolv=$1; join=$2; shift 2
  set -- --chdir /home/agent -- /bin/sh -c '{ echo 500 > /proc/self/oom_score_adj; } 2>/dev/null; command -v nice >/dev/null 2>&1 && exec nice -n 10 "$@"; exec "$@"' floq-prio \
    setpriv --reuid=$U --regid=$U --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs "$@"
  set -- --ro-bind "$META/$U.passwd" /etc/passwd --ro-bind "$META/$U.group" /etc/group --proc /proc --dev /dev \
    --bind "$HOMEDIR/.floq/tmp" /tmp --tmpfs /run --bind "$HOMEDIR" /home/agent "$@"
  for p in /etc/hosts /etc/ssl /etc/ca-certificates /etc/alternatives /etc/nsswitch.conf /etc/gitconfig /etc/localtime; do
    [ ! -e "$p" ] || set -- --ro-bind "$p" "$p" "$@"
  done
  [ ! -e "$resolv" ] || set -- --ro-bind "$resolv" /etc/resolv.conf "$@"
  set -- --perms 0755 --dir /etc --perms 0755 --dir /home "$@"
  [ ! -e /lib64 ] || set -- --symlink usr/lib64 /lib64 "$@"
  set -- --die-with-parent --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup-try --ro-bind /usr /usr \
    --symlink usr/bin /bin --symlink usr/sbin /sbin --symlink usr/lib /lib "$@"
  if [ "$join" = 1 ]; then
    timeout 60 nsenter --net="$NS" -- /usr/local/bin/floq-bwrap "$@" </dev/null
  else
    timeout 60 /usr/local/bin/floq-bwrap "$@" </dev/null
  fi
}
cd /
out=$(sandbox /etc/resolv.conf 0 /bin/sh /home/agent/probe.sh 2>"$LOG" | tail -n 1 | cut -c1-200)
if [ "$out" = SANDBOX-OK ]; then echo "R|bwrap|pass|"; else echo "R|bwrap|fail|$out $(last)"; fi

# --- the whole chain: bwrap inside the namespace, DNS and HTTPS through pasta ---
if [ "$NETOK" = 1 ]; then
  if sandbox "$META/$U.netns-resolv.conf" 1 curl -sS -o /dev/null -m 30 https://ghcr.io/v2/ >/dev/null 2>"$LOG"; then
    echo "R|sandbox_network|pass|"
  else
    echo "R|sandbox_network|fail|$(last)"
  fi
else
  echo "R|sandbox_network|notrun|the namespace has no network"
fi
exit 0
'@

# ---------------------------------------------------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------------------------------------------------
$script:WslExe = Join-Path $env:SystemRoot 'System32\wsl.exe'
$script:Created = New-Object System.Collections.ArrayList      # distributions this run started to create
$script:Holders = New-Object System.Collections.ArrayList      # hidden wsl.exe processes this run started
$script:ScriptNo = 0
$script:Checks = [ordered]@{}
$script:Memory = [ordered]@{}
$script:LinuxMemory = [ordered]@{}
$script:Details = [ordered]@{}
$LxssKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'

function Add-Check([string]$Id, [string]$Title) {
    $script:Checks[$Id] = [ordered]@{ id = $Id; title = $Title; status = 'not run'; reason = 'the script stopped before this check' }
}
Add-Check 'S1.share' 'Directory of the data distribution usable from sys through /mnt/wsl (read and write)'
Add-Check 'S1.owner' 'uid, gid and mode preserved in both directions'
Add-Check 'S1.flock' 'flock excludes across the two distributions'
Add-Check 'S1.fsync' 'fsync works on the shared directory'
Add-Check 'S1.sys_restart' 'Still works after terminating and restarting sys'
Add-Check 'S1.data_restart' 'Still works after restarting data while sys keeps running'
Add-Check 'S1.both_restart' 'Still works after restarting data and then sys'
Add-Check 'S2.control' 'Control: without a holder the instance stops by itself'
Add-Check 'S2.holder' 'A detached hidden wsl.exe keeps the instance running past 90 s after its parent exited'
Add-Check 'S3.import' 'Published runtime image exported and imported without Docker'
Add-Check 'S3.gocryptfs' 'gocryptfs mounts, writes and reads as an unprivileged user'
Add-Check 'S3.netns_nft' 'nftables rules load in a fresh network namespace'
Add-Check 'S3.pasta' 'pasta connects the namespace; allowed port open, blocked port closed'
Add-Check 'S3.bwrap' 'bubblewrap sandbox starts with the runtime arguments'
Add-Check 'S3.sandbox_network' 'DNS and HTTPS from bubblewrap inside the namespace'
Add-Check 'S4.loopback' 'Server on 127.0.0.1: reachable from Windows, not exposed on the LAN addresses'
Add-Check 'S4.any_address' 'Server on 0.0.0.0 (information): what Windows exposes'
Add-Check 'S4.other_mode' 'The same in the other WSL networking mode'
Add-Check 'S5.xz_import' 'wsl --import of an xz-compressed root filesystem'

# ---------------------------------------------------------------------------------------------------------------------
# Privacy: captured text never keeps names, addresses or paths
# ---------------------------------------------------------------------------------------------------------------------
$script:PrivateWords = @($env:USERNAME, $env:COMPUTERNAME, $env:USERDOMAIN, $env:USERDNSDOMAIN, (Split-Path -Leaf $env:USERPROFILE)) |
    Where-Object { $_ -and $_.Length -ge 2 } | Select-Object -Unique | Sort-Object -Property Length -Descending

function Protect-Text([string]$Text) {
    if (-not $Text) { return '' }
    $t = $Text -replace '[\r\n\t]+', ' '
    $t = $t -replace '\\\\[^\s"'']+', '<path>'
    $t = $t -replace '(?i)\b[a-z]:[\\/][^"''<>|]*', '<path>'
    $t = $t -replace '(?i)/(mnt/[a-z]|home|users)/[^\s"'']+', '<path>'
    $t = $t -replace '[^\s@<>"'']+@[^\s@<>"'']+\.[^\s@<>"'']+', '<address>'
    foreach ($w in $script:PrivateWords) {
        $t = $t -replace ('(?i)(?<![a-z0-9])' + [regex]::Escape($w) + '(?![a-z0-9])'), '<name>'
    }
    $t = $t -replace '(?<![\d.])\d{1,3}(\.\d{1,3}){3}(?![\d.])', '<ip>'
    $t = $t -replace '(?i)(?<![0-9a-z:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-z:])', '<ip>'
    $t = $t -replace '(?i)\b[0-9a-f]{2}([:-][0-9a-f]{2}){5}\b', '<mac>'
    $t = $t -replace '\bS-1-\d+(-\d+)+\b', '<sid>'
    $t = $t -replace '(?i)\{?\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b\}?', '<id>'
    $t = ($t -replace '[^\x20-\x7e]', '?').Trim()
    if ($t.Length -gt 300) { $t = $t.Substring(0, 300) + '...' }
    return $t
}

function Set-Check([string]$Id, [string]$Status, [string]$Reason) {
    $script:Checks[$Id].status = $Status
    $script:Checks[$Id].reason = Protect-Text $Reason
    Write-Host ('  {0,-9} {1}  {2}' -f $Status.ToUpperInvariant(), $Id, $script:Checks[$Id].reason)
}

# Checks of a section that did not get a result because something else broke.
function Set-Unfinished([string]$Prefix, [string]$Reason) {
    foreach ($id in @($script:Checks.Keys)) {
        if ($id.StartsWith($Prefix) -and $script:Checks[$id].status -eq 'not run') { Set-Check $id 'not run' $Reason }
    }
}

function Invoke-Section([string]$Title, [string]$Prefix, [scriptblock]$Body) {
    Write-Host ''
    Write-Host $Title
    try { & $Body } catch { Set-Unfinished $Prefix ('stopped: ' + $_.Exception.Message) }
}

# ---------------------------------------------------------------------------------------------------------------------
# Running programs. System.Diagnostics.Process instead of the call operator: raw bytes (no re-encoding of the 4 GB tar),
# no error records from stderr, a timeout, and waits short enough for Ctrl+C.
# ---------------------------------------------------------------------------------------------------------------------
function ConvertFrom-NativeBytes([byte[]]$Bytes) {
    if (-not $Bytes -or $Bytes.Length -eq 0) { return '' }
    # wsl.exe prints UTF-16 unless it honours WSL_UTF8=1; Linux programs print UTF-8.
    $n = [Math]::Min($Bytes.Length, 4000); $zeros = 0
    for ($i = 1; $i -lt $n; $i += 2) { if ($Bytes[$i] -eq 0) { $zeros++ } }
    if ($zeros -gt 0 -and $zeros -ge [int]($n / 8)) { $s = [Text.Encoding]::Unicode.GetString($Bytes) }
    else { $s = [Text.Encoding]::UTF8.GetString($Bytes) }
    return $s.Replace([string][char]0xFEFF, '').Replace([string][char]0, '')
}

function New-HiddenProcess([string]$File, [string]$ArgLine, [bool]$Redirect) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $File
    $psi.Arguments = $ArgLine
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WorkingDirectory = $env:SystemRoot
    $psi.RedirectStandardInput = $Redirect
    $psi.RedirectStandardOutput = $Redirect
    $psi.RedirectStandardError = $Redirect
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    return $p
}

function Invoke-Native([string]$File, [string]$ArgLine, [int]$TimeoutSec = 60, [string]$OutFile = '') {
    $p = New-HiddenProcess $File $ArgLine $true
    $outStream = $null; $errStream = New-Object System.IO.MemoryStream
    $timedOut = $false; $started = $false; $copyFailed = $false
    try {
        if ($OutFile) { $outStream = [IO.File]::Create($OutFile) } else { $outStream = New-Object System.IO.MemoryStream }
        [void]$p.Start(); $started = $true
        try { $p.StandardInput.Close() } catch { }
        $copyOut = $p.StandardOutput.BaseStream.CopyToAsync($outStream, 1048576)
        $copyErr = $p.StandardError.BaseStream.CopyToAsync($errStream)
        $clock = [Diagnostics.Stopwatch]::StartNew(); $nextNote = 30
        while (-not $p.WaitForExit(200)) {
            if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { $timedOut = $true; break }
            if ($OutFile -and $clock.Elapsed.TotalSeconds -ge $nextNote) {
                Write-Host ('    {0:N0} MB written after {1:N0} s' -f ($outStream.Length / 1MB), $clock.Elapsed.TotalSeconds)
                $nextNote += 30
            }
        }
        if ($timedOut) { try { $p.Kill() } catch { } ; [void]$p.WaitForExit(5000) }
        # A background process may keep a pipe open after the program ended: do not wait for it for ever.
        $limit = 10; if ($OutFile) { $limit = 120 }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (-not ($copyOut.IsCompleted -and $copyErr.IsCompleted) -and $clock.Elapsed.TotalSeconds -lt $limit) { Start-Sleep -Milliseconds 50 }
        if ($copyOut.Status -ne [Threading.Tasks.TaskStatus]::RanToCompletion) { $copyFailed = $true }
        $code = -1; if (-not $timedOut) { $code = $p.ExitCode }
        $text = ''; if (-not $OutFile) { $text = ConvertFrom-NativeBytes $outStream.ToArray() }
        $errText = ConvertFrom-NativeBytes $errStream.ToArray()
        return New-Object psobject -Property @{ ExitCode = $code; Out = $text; Err = $errText; TimedOut = $timedOut; CopyFailed = $copyFailed }
    } finally {
        if ($started) { try { if (-not $p.HasExited) { $p.Kill() } } catch { } }
        if ($outStream) { $outStream.Dispose() }
        $p.Dispose()
    }
}

function Get-Failure($Result) {
    if ($Result.TimedOut) { return 'timed out' }
    $t = $Result.Err; if (-not $t.Trim()) { $t = $Result.Out }
    return ('exit code {0}: {1}' -f $Result.ExitCode, $t.Trim())
}

# Everything that does not stop or remove a distribution. Destructive verbs are refused here on purpose.
function Invoke-Wsl([string]$ArgLine, [int]$TimeoutSec = 60, [string]$OutFile = '') {
    if ($ArgLine -match '(^|\s)(--unregister|--terminate|-t|--shutdown|--install|--uninstall|--update|--manage|--set-default|-s|--mount|--unmount)(\s|$)') {
        throw 'internal error: refused wsl.exe verb'
    }
    return Invoke-Native $script:WslExe $ArgLine $TimeoutSec $OutFile
}

function Assert-SpikeName([string]$Name) {
    if (($AllowedNames -cnotcontains $Name) -or ($Name -cnotmatch '^floq-spike-[a-z]+$')) { throw 'refused: not a floq-spike distribution' }
}

# The ONLY place that stops or removes a distribution. Any name that this run did not create itself is refused.
function Invoke-SpikeRemoval([ValidateSet('--terminate', '--unregister')][string]$Verb, [string]$Name) {
    Assert-SpikeName $Name
    if (-not $script:Created.Contains($Name)) { throw 'refused: this run did not create that distribution' }
    return Invoke-Native $script:WslExe ($Verb + ' ' + $Name) 120
}

# Names from the registry: wsl.exe output is localized when the list is empty.
function Get-DistroNames {
    if (-not (Test-Path $LxssKey)) { return }
    foreach ($k in @(Get-ChildItem $LxssKey -ErrorAction SilentlyContinue)) {
        $n = $k.GetValue('DistributionName'); if ($n) { [string]$n }
    }
}
function Get-RunningNames {
    $r = Invoke-Wsl '--list --running --quiet' 30
    if ($r.TimedOut) { throw 'wsl.exe did not answer in 30 s' }   # must not be read as "nothing is running"
    $lines = @($r.Out -split "\r?\n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    foreach ($n in @(Get-DistroNames)) { if ($lines -contains $n) { $n } }
}
function Test-Running([string]$Name) { return (@(Get-RunningNames) -contains $Name) }
function Get-OtherRunningCount { return @(Get-RunningNames | Where-Object { $_ -notlike 'floq-spike-*' }).Count }

function Import-Distro([string]$Name, [string]$Archive, [int]$TimeoutSec = 300) {
    Assert-SpikeName $Name
    if (@(Get-DistroNames) -contains $Name) { throw 'refused: the distribution already exists' }
    $dir = Join-Path $WorkDir ('disk\' + $Name)
    [void](New-Item -ItemType Directory -Path $dir)
    [void]$script:Created.Add($Name)
    return Invoke-Wsl ('--import {0} "{1}" "{2}" --version 2' -f $Name, $dir, $Archive) $TimeoutSec
}
function Import-Required([string]$Name, [string]$Archive) {
    $r = Import-Distro $Name $Archive
    if ($r.ExitCode -ne 0) { throw ('import failed, ' + (Get-Failure $r)) }
}

# wsl.exe arguments that run a script. Base64 avoids CRLF, a byte order mark and three layers of quoting.
function Get-ScriptArguments([string]$Name, [string]$Script, [string[]]$Parameters) {
    Assert-SpikeName $Name
    foreach ($a in @($Parameters)) { if ($a -and $a -cnotmatch '^[A-Za-z0-9._:/@-]+$') { throw 'internal error: unsafe script parameter' } }
    $lf = $Script.Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
    $b64 = [Convert]::ToBase64String((New-Object System.Text.UTF8Encoding($false)).GetBytes($lf))
    $script:ScriptNo++
    $file = '/tmp/floq-spike-{0}.sh' -f $script:ScriptNo
    $line = '-d {0} -u root --cd / --exec /bin/sh -c "echo {1} | base64 -d > {2} && exec /bin/sh {2} {3}"' -f $Name, $b64, $file, (@($Parameters) -join ' ')
    if ($line.Length -gt 32000) { throw 'internal error: script too long for a command line' }
    return $line
}
function Invoke-DistroScript([string]$Name, [string]$Script, [string[]]$Parameters = @(), [int]$TimeoutSec = 60) {
    $r = Invoke-Wsl (Get-ScriptArguments $Name $Script $Parameters) $TimeoutSec
    $results = @{}; $values = [ordered]@{}
    foreach ($line in ($r.Out -split "\r?\n")) {
        if ($line -cmatch '^R\|([a-z_]+)\|(pass|fail|notrun)\|(.*)$') { $results[$Matches[1]] = @{ status = $Matches[2]; reason = $Matches[3] } }
        elseif ($line -cmatch '^V\|([A-Za-z_]+)\|([A-Za-z0-9._+/-]{0,80})$') { $values[$Matches[1]] = $Matches[2] }
    }
    return New-Object psobject -Property @{ Results = $results; Values = $values; Raw = $r }
}
# '' when every named result passed, otherwise the first reason.
function Get-Problem($Run, [string[]]$Names) {
    foreach ($n in $Names) {
        if (-not $Run.Results.ContainsKey($n)) { return ('no result for {0}, {1}' -f $n, (Get-Failure $Run.Raw)) }
        if ($Run.Results[$n].status -ne 'pass') { return ('{0}: {1}' -f $n, $Run.Results[$n].reason) }
    }
    return ''
}
function Set-CheckFrom([string]$Id, [string]$Problem) {
    if ($Problem) { Set-Check $Id 'fail' $Problem } else { Set-Check $Id 'pass' '' }
}

# A hidden wsl.exe that keeps a distribution (or a server in it) running.
function Start-Holder([string]$Name, [string]$Script) {
    $p = New-HiddenProcess $script:WslExe (Get-ScriptArguments $Name $Script @()) $false
    [void]$p.Start()
    [void]$script:Holders.Add($p)
    return $p
}
function Stop-Holder($Process) { try { if (-not $Process.HasExited) { $Process.Kill(); [void]$Process.WaitForExit(5000) } } catch { } }

function Stop-Distro([string]$Name) {
    $r = Invoke-SpikeRemoval '--terminate' $Name
    if ($r.ExitCode -ne 0) { throw ('terminate failed, ' + (Get-Failure $r)) }
    for ($i = 0; $i -lt 20; $i++) { if (-not (Test-Running $Name)) { return }; Start-Sleep -Seconds 1 }
    throw 'the distribution was still running 20 s after terminate'
}

function Get-VerifiedFile([string]$Url, [string]$Sha256, [string]$Path) {
    Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing -TimeoutSec 120
    $sha = [Security.Cryptography.SHA256]::Create(); $fs = [IO.File]::OpenRead($Path)
    try { $actual = ([BitConverter]::ToString($sha.ComputeHash($fs)) -replace '-', '').ToLowerInvariant() } finally { $fs.Dispose(); $sha.Dispose() }
    if ($actual -cne $Sha256) { Remove-Item -LiteralPath $Path -Force; throw 'a download did not match its SHA-256, so it was deleted' }
}

# ---------------------------------------------------------------------------------------------------------------------
# Memory of the WSL virtual machine, as far as a normal user can read it
# ---------------------------------------------------------------------------------------------------------------------
function Add-MemorySample([string]$Id, [bool]$VmExpected) {
    $name = 'vmmemWSL'; $found = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
    if ($found.Count -eq 0) { $name = 'vmmem'; $found = @(Get-Process -Name $name -ErrorAction SilentlyContinue) }
    $sum = [long]0; foreach ($f in $found) { try { $sum += [long]$f.WorkingSet64 } catch { } }
    $s = [ordered]@{ vm_process = $name; working_set_mb = $null; host_free_mb = $null; other_running_distributions = Get-OtherRunningCount }
    if ($found.Count -eq 0) {
        $s.vm_process = 'none'
        if ($VmExpected) { $s.working_set_mb = 'not available' } else { $s.working_set_mb = 0 }
    } elseif ($sum -le 0) { $s.working_set_mb = 'not available' } else { $s.working_set_mb = [int]($sum / 1MB) }
    try { $s.host_free_mb = [int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024) } catch { $s.host_free_mb = 'not available' }
    $script:Memory[$Id] = $s
}
function Add-LinuxMemory([string]$Id, [string]$Name) {
    $run = Invoke-DistroScript $Name $ShFree
    $script:LinuxMemory[$Id] = $run.Values
}

# ---------------------------------------------------------------------------------------------------------------------
# S4 helpers
# ---------------------------------------------------------------------------------------------------------------------
function Get-FreePort {
    $l = New-Object System.Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $l.Start(); try { return ([Net.IPEndPoint]$l.LocalEndpoint).Port } finally { $l.Stop() }
}
function Test-Answer([string]$Address, [int]$Port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        if (-not $c.ConnectAsync($Address, $Port).Wait(3000)) { return $false }
        $s = $c.GetStream(); $s.ReadTimeout = 3000
        $buf = New-Object byte[] 256; $text = ''
        while ($text.Length -lt 64) {
            $n = $s.Read($buf, 0, $buf.Length); if ($n -le 0) { break }
            $text += [Text.Encoding]::ASCII.GetString($buf, 0, $n)
            if ($text.Contains('floq-spike-ok')) { return $true }
        }
        return $false
    } catch { return $false } finally { $c.Close() }
}
function Get-LanAddresses {
    foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
        if ($nic.OperationalStatus -ne 'Up' -or $nic.NetworkInterfaceType -eq 'Loopback') { continue }
        foreach ($u in $nic.GetIPProperties().UnicastAddresses) {
            if ($u.Address.AddressFamily -ne 'InterNetwork') { continue }
            $a = $u.Address.ToString()
            if ($a -notlike '127.*' -and $a -notlike '169.254.*') { $a }
        }
    }
}
function Measure-Exposure([int]$Port) {
    $o = [ordered]@{ reachable_127_0_0_1 = $false; reachable_localhost = $false; windows_listener_non_loopback = 'not available'; reachable_lan_address = 'not available' }
    for ($i = 0; $i -lt 10 -and -not $o.reachable_127_0_0_1; $i++) {
        $o.reachable_127_0_0_1 = Test-Answer '127.0.0.1' $Port
        if (-not $o.reachable_127_0_0_1) { Start-Sleep -Seconds 1 }
    }
    $o.reachable_localhost = Test-Answer 'localhost' $Port
    try {
        # No listener at all is reported as an error by this cmdlet; filter instead of asking for one port.
        $l = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -eq $Port })
        $o.windows_listener_non_loopback = (@($l | Where-Object { $_.LocalAddress -notlike '127.*' -and $_.LocalAddress -ne '::1' }).Count -gt 0)
    } catch { }
    $lan = @(Get-LanAddresses)
    if ($lan.Count -gt 0) {
        $o.reachable_lan_address = $false
        foreach ($a in $lan) { if (Test-Answer $a $Port) { $o.reachable_lan_address = $true } }
    }
    return $o
}

# ---------------------------------------------------------------------------------------------------------------------
# Preflight: nothing is created, downloaded or started before the confirmation
# ---------------------------------------------------------------------------------------------------------------------
function Stop-Preflight([string]$Message) { Write-Host ''; Write-Host $Message; Write-Host 'Nothing was changed.'; exit 2 }

if ($PSVersionTable.PSEdition -ne 'Desktop') { Stop-Preflight 'Please run this with Windows PowerShell 5.1 (powershell.exe), on Windows.' }
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { Stop-Preflight 'PowerShell is restricted by policy on this PC (constrained language mode), so the test cannot run.' }
if (-not [Environment]::Is64BitProcess -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Stop-Preflight 'This test needs 64-bit Windows PowerShell on an x64 PC (ARM64 is not covered).' }
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Stop-Preflight 'Please run this from a normal PowerShell window, not "as administrator".' }
$osBuild = [Environment]::OSVersion.Version.Build
if ($osBuild -lt 19041) { Stop-Preflight 'Windows build 19041 or newer is needed.' }
$osRevision = 0
try { $osRevision = [int](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').UBR } catch { }

if (-not (Test-Path -LiteralPath $script:WslExe)) { Stop-Preflight 'WSL is not installed on this PC. This script does not install it.' }
$oldUtf8 = $env:WSL_UTF8
$env:WSL_UTF8 = '1'
$versionRun = Invoke-Wsl '--version' 25
$versionLines = @($versionRun.Out -split "\r?\n" | Where-Object { $_.Trim() })
$wslVersion = $null; $wslKernel = 'unknown'
# By position, never by label: the labels are translated.
if ($versionRun.ExitCode -eq 0 -and $versionLines.Count -ge 2) {
    if ($versionLines[0] -match '(\d+\.\d+\.\d+(\.\d+)?)') { $wslVersion = [version]$Matches[1] }
    if ($versionLines[1] -match '(\d+\.\d+\.\d+(\.\d+)?(-\d+)?)') { $wslKernel = $Matches[1] }
}
if (-not $wslVersion -or $wslVersion -lt $MinWsl) {
    $env:WSL_UTF8 = $oldUtf8
    Stop-Preflight ('WSL is missing or older than {0}. This script does not install or update it. You can do that yourself with "wsl --update" (or "wsl --install --no-distribution") and run this again.' -f $MinWsl)
}

$BaseDir = $env:LOCALAPPDATA
if (-not $BaseDir -or $BaseDir -notmatch '^[A-Za-z]:\\') { $env:WSL_UTF8 = $oldUtf8; Stop-Preflight 'The local application data folder is not on a local drive.' }
$WorkDir = Join-Path $BaseDir 'floq-spike'
if (@(Get-DistroNames | Where-Object { $_ -like 'floq-spike-*' }).Count -gt 0) {
    $env:WSL_UTF8 = $oldUtf8
    Stop-Preflight 'A distribution named floq-spike-* already exists. If it is left over from an interrupted run, remove it as README.md explains, then run this again.'
}
if (Test-Path -LiteralPath $WorkDir) {
    $env:WSL_UTF8 = $oldUtf8
    Stop-Preflight 'The folder %LOCALAPPDATA%\floq-spike already exists. If it is left over from an interrupted run, delete it, then run this again.'
}

# The report goes where the user is; the script folder is the fallback when that place is read-only.
$OutDir = $null
foreach ($candidate in @((Get-Location -PSProvider FileSystem).ProviderPath, $PSScriptRoot)) {
    if (-not $candidate -or $OutDir) { continue }
    $probe = Join-Path $candidate ('floq-wsl-spike-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try { [IO.File]::WriteAllText($probe, 'x'); [IO.File]::Delete($probe); $OutDir = $candidate } catch { }
}
if (-not $OutDir) { $env:WSL_UTF8 = $oldUtf8; Stop-Preflight 'The report cannot be written to the current folder. Change to a folder of yours and run this again.' }

if ($SkipImage) { $needGb = 3; $download = 'about 21 MB'; $duration = 'about 6 minutes' }
else { $needGb = 14; $download = 'about 1.85 GB (1.81 GB of it is the published Floq runtime image)'; $duration = 'about 10 minutes plus the download' }
$freeGb = [Math]::Floor((New-Object IO.DriveInfo($WorkDir.Substring(0, 1))).AvailableFreeSpace / 1GB)
$otherAtStart = Get-OtherRunningCount

Write-Host ''
Write-Host 'Floq WSL test'
Write-Host '-------------'
Write-Host 'What it does:'
Write-Host '  - downloads small Linux systems (Alpine, Debian) and checks their SHA-256'
if (-not $SkipImage) { Write-Host '  - downloads the published Floq runtime image, by digest, without Docker' }
Write-Host '  - creates up to 6 temporary WSL distributions, all named floq-spike-*, and tests them'
Write-Host '  - removes them and its folder %LOCALAPPDATA%\floq-spike at the end, also after an error or Ctrl+C'
Write-Host '  - writes a .json and a .txt report into the current folder. Nothing is uploaded.'
Write-Host 'What it does not do: no administrator rights, no "wsl --shutdown", no change to .wslconfig or other distributions.'
Write-Host ''
Write-Host ('Download:   {0}' -f $download)
Write-Host ('Disk space: {0} GB needed while it runs, {1} GB free' -f $needGb, $freeGb)
Write-Host ('Duration:   {0}' -f $duration)
if ($otherAtStart -gt 0) { Write-Host ('Note: {0} other distribution(s) are running. They are left alone, but they make the memory numbers less exact.' -f $otherAtStart) }
Write-Host ''
if ($freeGb -lt $needGb) { $env:WSL_UTF8 = $oldUtf8; Stop-Preflight 'There is not enough free disk space.' }
$answer = Read-Host 'Type yes to start'
if ($answer -notmatch '^\s*(yes|y)\s*$') { $env:WSL_UTF8 = $oldUtf8; Stop-Preflight 'Cancelled.' }

# ---------------------------------------------------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------------------------------------------------
$startedAt = [DateTime]::UtcNow
$network = 'unknown'; $kernelRunning = 'unknown'
$finished = $false; $stopReason = 'interrupted'; $exitCode = 1
$workCreated = $false; $script:PidFileS2 = ''
$cleanup = [ordered]@{ distributions_removed = $false; folder_removed = $false; shared_mount_removed = 'not needed' }

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    [void](New-Item -ItemType Directory -Path $WorkDir)
    $workCreated = $true   # only after New-Item: cleanup must never delete a folder this run did not create
    Add-MemorySample 'before' ($otherAtStart -gt 0)

    Write-Host ''
    Write-Host 'Preparing'
    $alpine = Join-Path $WorkDir 'alpine.tar.gz'
    Get-VerifiedFile $AlpineUrl $AlpineSha $alpine
    foreach ($n in @('floq-spike-data', 'floq-spike-sys')) { Import-Required $n $alpine }
    $info = Invoke-DistroScript 'floq-spike-sys' $ShInfo
    if ($info.Values['kernel'] -match '^\d+\.\d+\.\d+(\.\d+)?(-microsoft-standard-WSL2\+?)?$') { $kernelRunning = $info.Values['kernel'] }
    elseif ($info.Values['kernel'] -match '^(\d+\.\d+\.\d+(\.\d+)?)') { $kernelRunning = $Matches[1] + ' (custom build)' }
    if (@('nat', 'mirrored', 'none', 'virtioproxy', 'bridged') -contains $info.Values['networking']) { $network = $info.Values['networking'] }
    Write-Host ('  WSL {0}, kernel {1}, networking mode {2}' -f $wslVersion, $kernelRunning, $network)
    Start-Sleep -Seconds 5
    Add-LinuxMemory 'idle' 'floq-spike-sys'
    Add-MemorySample 'during_idle' $true

    # --- S1 ----------------------------------------------------------------------------------------------------------
    Invoke-Section 'S1: sharing a directory between two distributions' 'S1.' {
        $s1 = [ordered]@{}; $script:Details['S1'] = $s1
        $keep = 'exec sleep 3600'
        $holdData = Start-Holder 'floq-spike-data' $keep
        $holdSys = Start-Holder 'floq-spike-sys' $keep
        $up = Invoke-DistroScript 'floq-spike-data' $ShDataUp @('first')
        $problem = Get-Problem $up @('publish')
        if ($problem) { Set-Check 'S1.share' 'fail' $problem; throw 'the directory could not be shared' }

        $a = Invoke-DistroScript 'floq-spike-sys' $ShSysCheck @('first', 'first')
        $b = Invoke-DistroScript 'floq-spike-data' $ShDataVerify @('first')
        $s1['fs_type'] = $a.Values['fs_type']
        $problem = Get-Problem $a @('mount', 'read', 'write'); if (-not $problem) { $problem = Get-Problem $b @('seen') }
        Set-CheckFrom 'S1.share' $problem
        if ($problem) { throw 'the shared directory does not work' }
        $problem = Get-Problem $a @('owner'); if (-not $problem) { $problem = Get-Problem $b @('owner') }
        Set-CheckFrom 'S1.owner' $problem
        Set-CheckFrom 'S1.fsync' (Get-Problem $a @('fsync'))
        $lockHolder = Start-Holder 'floq-spike-sys' $ShLockHold
        $l = Invoke-DistroScript 'floq-spike-data' $ShLockTest @() 90
        Set-CheckFrom 'S1.flock' (Get-Problem $l @('flock'))
        Stop-Holder $lockHolder

        Stop-Holder $holdSys; Stop-Distro 'floq-spike-sys'
        $holdSys = Start-Holder 'floq-spike-sys' $keep
        $a = Invoke-DistroScript 'floq-spike-sys' $ShSysCheck @('second', 'first')
        $b = Invoke-DistroScript 'floq-spike-data' $ShDataVerify @('second')
        $problem = Get-Problem $a @('mount', 'read', 'write', 'owner', 'fsync'); if (-not $problem) { $problem = Get-Problem $b @('seen', 'owner') }
        Set-CheckFrom 'S1.sys_restart' $problem

        Stop-Holder $holdData; Stop-Distro 'floq-spike-data'
        $peek = Invoke-DistroScript 'floq-spike-sys' $ShPeek
        $s1['while_data_stopped_mount_visible'] = $peek.Values['mount_visible']
        $s1['while_data_stopped_files_readable'] = $peek.Values['files_readable']
        $holdData = Start-Holder 'floq-spike-data' $keep
        $up = Invoke-DistroScript 'floq-spike-data' $ShDataUp @('third')
        $s1['stale_mounts_removed_after_data_restart'] = $up.Values['stale_mounts_removed']
        $problem = Get-Problem $up @('publish')
        if (-not $problem) {
            $a = Invoke-DistroScript 'floq-spike-sys' $ShSysCheck @('third', 'first', 'third')
            $b = Invoke-DistroScript 'floq-spike-data' $ShDataVerify @('third')
            $problem = Get-Problem $a @('mount', 'read', 'write', 'owner', 'fsync'); if (-not $problem) { $problem = Get-Problem $b @('seen', 'owner') }
        }
        Set-CheckFrom 'S1.data_restart' $problem

        Stop-Holder $holdSys; Stop-Distro 'floq-spike-sys'
        $holdSys = Start-Holder 'floq-spike-sys' $keep
        $a = Invoke-DistroScript 'floq-spike-sys' $ShSysCheck @('fourth', 'first', 'third')
        $b = Invoke-DistroScript 'floq-spike-data' $ShDataVerify @('fourth')
        $problem = Get-Problem $a @('mount', 'read', 'write', 'owner', 'fsync'); if (-not $problem) { $problem = Get-Problem $b @('seen', 'owner') }
        Set-CheckFrom 'S1.both_restart' $problem
    }

    # --- S4 ----------------------------------------------------------------------------------------------------------
    Invoke-Section 'S4: localhost forwarding and LAN exposure' 'S4.' {
        $other = 'mirrored'; if ($network -eq 'mirrored') { $other = 'nat' }
        Set-Check 'S4.other_mode' 'not run' ('this PC uses {0}; testing {1} means changing .wslconfig, which this script never does' -f $network, $other)
        $s4 = [ordered]@{}; $script:Details['S4'] = $s4
        $p1 = Get-FreePort; $p2 = Get-FreePort
        while ($p2 -eq $p1) { $p2 = Get-FreePort }
        $h1 = Start-Holder 'floq-spike-sys' ('exec nc -lk -s 127.0.0.1 -p {0} -e /bin/echo floq-spike-ok' -f $p1)
        $h2 = Start-Holder 'floq-spike-sys' ('exec nc -lk -s 0.0.0.0 -p {0} -e /bin/echo floq-spike-ok' -f $p2)
        Start-Sleep -Seconds 3
        $e1 = Measure-Exposure $p1; $s4['bound_to_127_0_0_1'] = $e1
        $e2 = Measure-Exposure $p2; $s4['bound_to_0_0_0_0'] = $e2
        if ($h1.HasExited) { Set-Check 'S4.loopback' 'not run' 'the test server did not start' }
        elseif (-not $e1.reachable_127_0_0_1) { Set-Check 'S4.loopback' 'fail' 'not reachable from Windows through localhost' }
        elseif ($e1.windows_listener_non_loopback -eq $true -or $e1.reachable_lan_address -eq $true) { Set-Check 'S4.loopback' 'fail' 'exposed on a LAN address of this PC' }
        elseif ($e1.windows_listener_non_loopback -isnot [bool] -and $e1.reachable_lan_address -isnot [bool]) { Set-Check 'S4.loopback' 'not run' 'reachable through localhost, but LAN exposure could not be measured' }
        else { Set-Check 'S4.loopback' 'pass' '' }
        if ($h2.HasExited) { Set-Check 'S4.any_address' 'not run' 'the test server did not start' }
        elseif (-not $e2.reachable_127_0_0_1) { Set-Check 'S4.any_address' 'fail' 'not reachable from Windows through localhost' }
        else { Set-Check 'S4.any_address' 'pass' ('measured only; non-loopback listener: {0}, answers on a LAN address: {1}' -f $e2.windows_listener_non_loopback, $e2.reachable_lan_address) }
        Stop-Holder $h1; Stop-Holder $h2
    }

    # --- S2 ----------------------------------------------------------------------------------------------------------
    Invoke-Section 'S2: keeping an instance alive (takes about 100 seconds)' 'S2.' {
        $s2 = [ordered]@{}; $script:Details['S2'] = $s2
        foreach ($n in @('floq-spike-hold', 'floq-spike-ctl')) { Import-Required $n $alpine }
        $script:PidFileS2 = Join-Path $WorkDir 'holder.pid'
        $env:FLOQ_SPIKE_PIDFILE = $script:PidFileS2
        $child = "`$p = Start-Process -FilePath '{0}' -ArgumentList '-d floq-spike-hold -u root --cd / --exec /bin/sleep 900' -WindowStyle Hidden -PassThru; [IO.File]::WriteAllText(`$env:FLOQ_SPIKE_PIDFILE, [string]`$p.Id)" -f $script:WslExe.Replace("'", "''")
        $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $launcher = New-HiddenProcess $psExe ('-NoProfile -NonInteractive -Command "{0}"' -f $child) $false
        [void]$launcher.Start()
        $exited = $false
        for ($i = 0; $i -lt 300 -and -not $exited; $i++) { $exited = $launcher.WaitForExit(200) }
        if (-not $exited) { try { $launcher.Kill() } catch { } }
        Remove-Item Env:\FLOQ_SPIKE_PIDFILE -ErrorAction SilentlyContinue
        if (-not $exited -or -not (Test-Path -LiteralPath $script:PidFileS2)) { throw 'the launcher process did not start the holder' }
        $holderId = [int][IO.File]::ReadAllText($script:PidFileS2)
        for ($i = 0; $i -lt 30 -and -not (Test-Running 'floq-spike-hold'); $i++) { Start-Sleep -Seconds 1 }
        if (-not (Test-Running 'floq-spike-hold')) { throw 'the instance did not start' }

        [void](Invoke-DistroScript 'floq-spike-ctl' 'exit 0')
        $clock = [Diagnostics.Stopwatch]::StartNew(); $holdStopped = $null; $ctlStopped = $null
        while ($clock.Elapsed.TotalSeconds -lt 100) {
            $running = @(Get-RunningNames); $sec = [int]$clock.Elapsed.TotalSeconds
            if ($null -eq $ctlStopped -and $running -notcontains 'floq-spike-ctl') { $ctlStopped = $sec }
            if ($null -eq $holdStopped -and $running -notcontains 'floq-spike-hold') { $holdStopped = $sec }
            Start-Sleep -Seconds 4
        }
        if ($null -eq $holdStopped -and -not (Test-Running 'floq-spike-hold')) { $holdStopped = [int]$clock.Elapsed.TotalSeconds }
        $s2['control_stopped_after_s'] = $ctlStopped
        $s2['holder_instance_stopped_after_s'] = $holdStopped
        $s2['holder_process_alive_at_end'] = [bool](Get-Process -Id $holderId -ErrorAction SilentlyContinue)
        if ($null -ne $ctlStopped) { Set-Check 'S2.control' 'pass' ('stopped after about {0} s' -f $ctlStopped) }
        else { Set-Check 'S2.control' 'fail' 'still running after 100 s without a holder (maybe instanceIdleTimeout is set in .wslconfig)' }
        if ($null -ne $holdStopped) { Set-Check 'S2.holder' 'fail' ('stopped after about {0} s' -f $holdStopped) }
        elseif ($null -eq $ctlStopped) { Set-Check 'S2.holder' 'not run' 'inconclusive: the instance without a holder did not stop either' }
        else { Set-Check 'S2.holder' 'pass' 'running 100 s after the parent process exited' }
    }

    # --- S5 ----------------------------------------------------------------------------------------------------------
    Invoke-Section 'S5: importing an xz-compressed root filesystem' 'S5.' {
        $debian = Join-Path $WorkDir 'debian.tar.xz'
        Get-VerifiedFile $DebianUrl $DebianSha $debian
        $r = Import-Distro 'floq-spike-xz' $debian
        if ($r.ExitCode -ne 0) { Set-Check 'S5.xz_import' 'fail' ('import: ' + (Get-Failure $r)) }
        else {
            $run = Invoke-DistroScript 'floq-spike-xz' 'if grep -q "^12" /etc/debian_version; then echo "R|debian|pass|"; else echo "R|debian|fail|unexpected content"; fi'
            Set-CheckFrom 'S5.xz_import' (Get-Problem $run @('debian'))
        }
    }

    # --- S3 ----------------------------------------------------------------------------------------------------------
    if ($SkipImage) {
        Write-Host ''; Write-Host 'S3: skipped'
        Set-Unfinished 'S3.' 'skipped with -SkipImage'
    } else {
        Invoke-Section 'S3: the published runtime image (large download)' 'S3.' {
            $setup = Invoke-DistroScript 'floq-spike-sys' $ShCraneSetup @($CraneUrl, $CraneSha) 600
            $problem = Get-Problem $setup @('crane')
            if ($problem) { throw $problem }
            $tar = Join-Path $WorkDir 'runtime.tar'
            Write-Host '  downloading and unpacking the image (about 4,400 MB unpacked)'
            $r = Invoke-Wsl (Get-ScriptArguments 'floq-spike-sys' $ShExport @($ImageRef)) 10800 $tar
            if ($r.ExitCode -ne 0) { throw ('image download failed, ' + (Get-Failure $r)) }
            if ($r.CopyFailed) { throw 'the image could not be written completely to disk' }
            Write-Host '  importing it'
            $r = Import-Distro 'floq-spike-rt' $tar 3600
            Remove-Item -LiteralPath $tar -Force -ErrorAction SilentlyContinue
            Set-CheckFrom 'S3.import' $(if ($r.ExitCode -ne 0) { 'import: ' + (Get-Failure $r) } else { '' })
            if ($r.ExitCode -ne 0) { throw 'the image was not imported' }
            $run = Invoke-DistroScript 'floq-spike-rt' $ShProbes @() 600
            $script:Details['S3'] = $run.Values
            foreach ($n in @('gocryptfs', 'netns_nft', 'pasta', 'bwrap', 'sandbox_network')) {
                if ($run.Results.ContainsKey($n) -and $run.Results[$n].status -eq 'notrun') { Set-Check ('S3.' + $n) 'not run' $run.Results[$n].reason }
                elseif (-not $run.Results.ContainsKey($n)) { Set-Check ('S3.' + $n) 'not run' ('the probe gave no result, ' + (Get-Failure $run.Raw)) }
                else { Set-CheckFrom ('S3.' + $n) (Get-Problem $run @($n)) }
            }
            Add-LinuxMemory 'after_S3' 'floq-spike-rt'
            Add-MemorySample 'during_after_S3' $true
        }
    }

    # --- Memory after ------------------------------------------------------------------------------------------------
    Write-Host ''
    Write-Host 'Memory after stopping the test distributions (takes 90 seconds)'
    Add-MemorySample 'during_end' $true
    # Unpublish first: a mount left in /mnt/wsl would keep the data disk in use.
    if (@(Get-DistroNames) -contains 'floq-spike-data') {
        $u = Invoke-DistroScript 'floq-spike-data' $ShUnpublish
        if (Get-Problem $u @('unpublish')) { $cleanup.shared_mount_removed = $false } else { $cleanup.shared_mount_removed = $true }
    }
    foreach ($h in @($script:Holders)) { Stop-Holder $h }
    foreach ($n in @($script:Created)) { if (@(Get-DistroNames) -contains $n) { [void](Invoke-SpikeRemoval '--terminate' $n) } }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Seconds 10
    Add-MemorySample 'after_10s' ($otherAtStart -gt 0)
    while ($clock.Elapsed.TotalSeconds -lt 90) { Start-Sleep -Seconds 1 }
    Add-MemorySample 'after_90s' ($otherAtStart -gt 0)
    $finished = $true; $stopReason = ''; $exitCode = 0
} catch {
    $stopReason = Protect-Text $_.Exception.Message
    Write-Host ''
    Write-Host ('Stopped: ' + $stopReason)
} finally {
    # Runs after success, an error and Ctrl+C. A second Ctrl+C must not interrupt the removal.
    $oldCtrlC = $false
    try { $oldCtrlC = [Console]::TreatControlCAsInput; [Console]::TreatControlCAsInput = $true } catch { }
    Write-Host ''
    Write-Host 'Removing the test distributions and files, please wait'
    foreach ($h in @($script:Holders)) { Stop-Holder $h }
    try {
        # The detached holder of S2. Its id is only trusted while it is still a wsl.exe started during this run.
        if ($script:PidFileS2 -and (Test-Path -LiteralPath $script:PidFileS2)) {
            $hp = Get-Process -Id ([int][IO.File]::ReadAllText($script:PidFileS2)) -ErrorAction SilentlyContinue
            if ($hp -and $hp.ProcessName -eq 'wsl' -and $hp.StartTime.ToUniversalTime() -ge $startedAt) { $hp.Kill() }
        }
    } catch { }
    Remove-Item Env:\FLOQ_SPIKE_PIDFILE -ErrorAction SilentlyContinue
    try {
        if (-not $finished -and $script:Created.Contains('floq-spike-data') -and (@(Get-DistroNames) -contains 'floq-spike-data')) {
            $u = Invoke-DistroScript 'floq-spike-data' $ShUnpublish
            if (Get-Problem $u @('unpublish')) { $cleanup.shared_mount_removed = $false } else { $cleanup.shared_mount_removed = $true }
        }
    } catch { $cleanup.shared_mount_removed = $false }
    # An interrupted import can finish in the WSL service a moment later, so the names must stay away for two rounds.
    $quiet = 0
    for ($round = 0; $round -lt 12 -and $quiet -lt 2; $round++) {
        $left = @(Get-DistroNames | Where-Object { $script:Created.Contains($_) })
        if ($left.Count -eq 0) { $quiet++; if ($finished -or $script:Created.Count -eq 0) { $quiet = 2 } else { Start-Sleep -Seconds 3 }; continue }
        $quiet = 0
        foreach ($n in $left) {
            try { [void](Invoke-SpikeRemoval '--terminate' $n); [void](Invoke-SpikeRemoval '--unregister' $n) } catch { }
        }
        if (@(Get-DistroNames | Where-Object { $script:Created.Contains($_) }).Count -gt 0) { Start-Sleep -Seconds 3 }
    }
    $left = @(Get-DistroNames | Where-Object { $script:Created.Contains($_) })
    $cleanup.distributions_removed = ($left.Count -eq 0)
    # The folder holds the virtual disks: it is deleted only when nothing registered can still use it.
    if ($workCreated -and $left.Count -eq 0 -and $WorkDir -ceq (Join-Path $env:LOCALAPPDATA 'floq-spike')) {
        for ($i = 0; $i -lt 10 -and (Test-Path -LiteralPath $WorkDir); $i++) {
            $item = Get-Item -LiteralPath $WorkDir -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { break }
            try { Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction Stop } catch { Start-Sleep -Seconds 2 }
        }
    }
    $cleanup.folder_removed = -not (Test-Path -LiteralPath $WorkDir)
    $env:WSL_UTF8 = $oldUtf8

    # --- Report ------------------------------------------------------------------------------------------------------
    try {
        $returned = 'not available'
        if ($script:Memory.Contains('before') -and $script:Memory.Contains('after_90s')) {
            $m0 = $script:Memory['before'].working_set_mb; $m1 = $script:Memory['after_90s'].working_set_mb
            if ($m0 -is [int] -and $m1 -is [int]) { $returned = ($m1 -le $m0 + 256) }
        }
        $checks = @($script:Checks.Values)
        $report = [ordered]@{
            schema = 1; script_version = $ScriptVersion
            started_utc = $startedAt.ToString('yyyy-MM-ddTHH:mm:ssZ'); finished_utc = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
            completed = $finished; stop_reason = $stopReason; image_skipped = [bool]$SkipImage
            windows_build = ('{0}.{1}' -f $osBuild, $osRevision)
            wsl_version = $wslVersion.ToString(); wsl_kernel_packaged = $wslKernel; kernel_running = $kernelRunning
            networking_mode = $network
            checks = $checks
            memory = [ordered]@{ returned_after_90s = $returned; note = 'Working set of the shared WSL virtual machine. Other running distributions are part of it.'; samples = $script:Memory; inside_linux = $script:LinuxMemory }
            details = $script:Details
            cleanup = $cleanup
        }
        $t = New-Object System.Collections.ArrayList
        [void]$t.Add('Floq WSL test'); [void]$t.Add('')
        [void]$t.Add('Windows build:    ' + $report.windows_build)
        [void]$t.Add('WSL version:      ' + $report.wsl_version)
        [void]$t.Add('Kernel:           ' + $kernelRunning)
        [void]$t.Add('Networking mode:  ' + $network)
        [void]$t.Add('Completed:        ' + $finished); if ($stopReason) { [void]$t.Add('Stopped because:  ' + $stopReason) }
        [void]$t.Add(''); [void]$t.Add('Checks')
        foreach ($c in $checks) {
            [void]$t.Add(('  {0,-8} {1,-19} {2}' -f $c.status.ToUpperInvariant(), $c.id, $c.title))
            if ($c.reason) { [void]$t.Add('                               ' + $c.reason) }
        }
        [void]$t.Add(''); [void]$t.Add('Memory of the WSL virtual machine (MB)')
        foreach ($k in @($script:Memory.Keys)) {
            $s = $script:Memory[$k]
            [void]$t.Add(('  {0,-16} vm: {1,-14} free on Windows: {2,-14} other distributions running: {3}' -f $k, $s.working_set_mb, $s.host_free_mb, $s.other_running_distributions))
        }
        [void]$t.Add('  returned after 90 s: ' + $returned)
        foreach ($k in @($script:LinuxMemory.Keys)) {
            $s = $script:LinuxMemory[$k]
            [void]$t.Add(('  free -m, {0,-9} total: {1}, used: {2}, available: {3}' -f $k, $s['total_mb'], $s['used_mb'], $s['available_mb']))
        }
        [void]$t.Add(''); [void]$t.Add('Cleanup')
        foreach ($k in @($cleanup.Keys)) { [void]$t.Add(('  {0}: {1}' -f $k, $cleanup[$k])) }
        $name = 'floq-wsl-spike-result-' + $startedAt.ToString('yyyyMMdd-HHmmss')
        $enc = New-Object System.Text.UTF8Encoding($false)
        [IO.File]::WriteAllText((Join-Path $OutDir ($name + '.json')), (ConvertTo-Json -InputObject $report -Depth 8), $enc)
        [IO.File]::WriteAllText((Join-Path $OutDir ($name + '.txt')), ((@($t) -join [Environment]::NewLine) + [Environment]::NewLine), $enc)
        Write-Host ''
        Write-Host ('Report written: {0}.json and {0}.txt' -f $name)
    } catch { Write-Host ('The report could not be written: ' + (Protect-Text $_.Exception.Message)) }
    if (-not $cleanup.distributions_removed) {
        Write-Host 'These test distributions could not be removed. Remove each one yourself:'
        foreach ($n in $left) { Write-Host ('  wsl --unregister ' + $n) }
    }
    if (-not $cleanup.folder_removed) { Write-Host 'The folder %LOCALAPPDATA%\floq-spike could not be removed. Delete it after the test distributions are gone.' }
    try { [Console]::TreatControlCAsInput = $oldCtrlC } catch { }
}
exit $exitCode
