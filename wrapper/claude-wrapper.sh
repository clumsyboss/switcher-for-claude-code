#!/bin/sh
# Switcher for Claude Code: the pin wrapper for macOS and Linux.
#
# Claude Code starts each chat through `claudeCode.claudeProcessWrapper` when
# that setting is on, as
#     claude-wrapper.sh <real claude> <claude's arguments...>
# The switcher turns it on while something is pinned or the list has a live
# line (chats that follow the live account in pockets). This finds the
# chat's id in the arguments (--resume=<id> or --session-id=<id>, or the
# two-part forms) and the folder it starts in, and looks both up in the pins
# file named by CLAUDESWITCHER_PINS:
#     pass<TAB>account<TAB>expiresAtMs<TAB>file
#     login<TAB>account<TAB>expiresAtMs<TAB>dir
#     live<TAB>account
#     chat<TAB>id<TAB>account        folder<TAB>folder<TAB>account
# The chat's own pin wins, then the deepest pinned folder. A pinned chat is
# started on that account's pinning login: CLAUDE_SECURESTORAGE_CONFIG_DIR
# points at <pins folder>/pinning/<account>, which moves only where Claude
# Code keeps its login (settings, skills and history stay in ~/.claude).
# The login must last at least another hour, or the chat could stop mid-way;
# otherwise, and for every chat that isn't pinned, it starts exactly as
# Claude Code asked (the active account). CLAUDE_CONFIG_DIR is never touched.
#
# A pinned chat is noted in pinning/.inuse/<pid>.json. `exec` replaces this
# script with claude (same pid), so input, output and signals go straight to
# it, but nothing is left to delete the note: the switcher ignores notes whose
# pid has ended.
#
# Seats (Linux only): the chat is started through a seat of its own,
# pinning/.seats/<pid>, a symbolic link to the account's folder, and the note
# names it ("seat"). The switcher moves the running chat to another account by
# pointing the seat at that account's folder (Claude Code reads its login again
# when it changes). Nothing is left to remove the seat either: the switcher
# removes seats whose pid has ended, as links only. If anything about the seat
# fails, the chat starts on the account's folder itself, as before. macOS has
# no seats: the Keychain item's name comes from the folder's path.
#
# Pockets (first choice): when the account has a pass (its login without the
# refresh token, pinning/.passes/<account>.json, written by the switcher) that
# lasts another 15 minutes, the chat gets a pocket of its own,
# pinning/.pockets/<pid>, and its record pinning/.pockets/<pid>.json, and
# starts with CLAUDE_SECURESTORAGE_CONFIG_DIR at the pocket. Linux: the pass
# is copied in as .credentials.json. macOS: it goes into the pocket's own
# Keychain item (named from the pocket's path, as Claude Code names it), with
# a placeholder .credentials.json ({}); a pass too long for `security -i`'s
# input goes in through osascript's (kc_jxa). The switcher moves the chat by writing
# another account's pass into the pocket, and removes pockets whose pid has
# ended. If anything about the pocket fails, or there is no usable pass, the
# chat starts the older way (a seat, else the account's folder), and without
# a pinning login either, as Claude Code asked.
#
# Following pockets: a chat no pin names, when the list has a live line (the
# active account) and that account's own pass lasts another 15 minutes, gets a
# pocket the same way, with "follow":true in its record and its note: the
# switcher writes the live account's pass into it at each switch. No seat, no
# pinning folder and no settings file for such a chat: if the pocket fails, it
# starts as Claude Code asked. Never when the environment already chooses a
# login (CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_SECURESTORAGE_CONFIG_DIR or
# CLAUDE_CONFIG_DIR set and not empty): then it starts as asked too.
#
# `claude-wrapper.sh --switcher-selftest` prints "claudeswitcher-wrapper ok
# <version>" and starts nothing.

[ "$#" -gt 0 ] || { echo "claude-wrapper: no program to run" >&2; exit 2; }
if [ "$1" = "--switcher-selftest" ]; then echo "claudeswitcher-wrapper ok 1.11.1"; exit 0; fi

# macOS: the script osascript runs (JavaScript for Automation) to write a pass too long for one `security -i` line,
# the same as lib/keychain.js's JXA (a check keeps the two alike). It holds no secret: the pass comes on its standard
# input, as JSON {service, account, value: base64}; it removes any item of that name through /usr/bin/security, adds
# the pass, and answers {"ok":true} once the item is added.
kc_jxa() {
  cat <<'JXA_END'
ObjC.import('Foundation'); ObjC.import('Security');
function run(argv) {
  if (argv[0] !== 'write' && argv[0] !== 'probe') return JSON.stringify({ ok: false, step: 'mode' });
  var ok = typeof $.SecItemAdd === 'function' && typeof $.SecAccessCreate === 'function' && typeof $.SecTrustedApplicationCreateFromPath === 'function';
  if (!ok) return JSON.stringify({ ok: false, step: 'bridge' });
  var data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  var req = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
  var value = $.NSData.alloc.initWithBase64EncodedStringOptions($(req.value), 0);
  if (!value || value.isNil()) return JSON.stringify({ ok: false, step: 'value' });
  var old = req.old ? $.NSData.alloc.initWithBase64EncodedStringOptions($(req.old), 0) : null;
  if (req.old && (!old || old.isNil())) return JSON.stringify({ ok: false, step: 'value' });
  var app = Ref();
  var st = $.SecTrustedApplicationCreateFromPath('/usr/bin/security', app);
  if (st !== 0) return JSON.stringify({ ok: false, step: 'app', status: st });
  var access = Ref();
  st = $.SecAccessCreate($(req.service), $.NSArray.arrayWithObject(app[0]), access);
  if (st !== 0) return JSON.stringify({ ok: false, step: 'access', status: st });
  function add(v) {
    var q = $.NSMutableDictionary.dictionary;
    q.setObjectForKey($.kSecClassGenericPassword, $.kSecClass);
    q.setObjectForKey($(req.service), $.kSecAttrService);
    q.setObjectForKey($(req.account), $.kSecAttrAccount);
    q.setObjectForKey($(req.service), $.kSecAttrLabel);
    q.setObjectForKey(access[0], $.kSecAttrAccess);
    q.setObjectForKey(v, $.kSecValueData);
    return $.SecItemAdd(q, null);
  }
  var del = $.NSTask.launchedTaskWithLaunchPathArguments('/usr/bin/security', $(['delete-generic-password', '-a', req.account, '-s', req.service]));
  del.waitUntilExit;
  var ds = del.terminationStatus;
  if (ds !== 0 && ds !== 44) return JSON.stringify({ ok: false, step: 'delete', status: ds });
  st = add(value);
  if (st === 0) return JSON.stringify({ ok: true, step: 'add', status: 0 });
  var back = old ? add(old) : null;
  return JSON.stringify({ ok: false, step: 'add', status: st, restored: back === 0 });
}
JXA_END
}

sid=""
prev=""
has_settings=""
for a in "$@"; do
  case "$a" in
    --resume=*) sid="${a#--resume=}" ;;
    --session-id=*) sid="${a#--session-id=}" ;;
    --settings|--settings=*) has_settings=1 ;;
  esac
  if [ "$prev" = "--resume" ] || [ "$prev" = "--session-id" ]; then sid="$a"; fi
  prev="$a"
done
case "$sid" in
  ''|*[!A-Za-z0-9-]*) sid="" ;;
esac
[ "${#sid}" -ge 8 ] && [ "${#sid}" -le 64 ] || sid=""

if [ -n "$CLAUDESWITCHER_PINS" ] && [ -f "$CLAUDESWITCHER_PINS" ]; then
  root=$(dirname "$CLAUDESWITCHER_PINS")
  cwd=$(pwd -P 2>/dev/null || pwd)
  now=$(date +%s)
  # Prints "<account><TAB><dir><TAB><pass file><TAB><follow>" when the chat's account has a
  # pinning login that lasts another hour in its own folder under root/pinning
  # (else "-" for the dir), or a pass that lasts another 15 minutes in its own
  # file under root/pinning/.passes (else "-" for the file). No pin names it: the live
  # account's pass, for a following pocket ("1"; never a pinning login), unless the
  # environment chooses a login (nf empty).
  nf=1
  [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] || [ -n "$CLAUDE_SECURESTORAGE_CONFIG_DIR" ] || [ -n "$CLAUDE_CONFIG_DIR" ] && nf=
  # macOS: folders are compared without case, as its file system names them by default; not on a volume made
  # case-sensitive (the folder isn't found again under its name in the other case).
  ci=""
  if [ "$(uname -s 2>/dev/null)" = "Darwin" ]; then
    flip=$(printf '%s' "$cwd" | tr 'a-z' 'A-Z')
    [ "$flip" = "$cwd" ] && flip=$(printf '%s' "$cwd" | tr 'A-Z' 'a-z')
    if [ "$flip" = "$cwd" ] || [ "$cwd" -ef "$flip" ]; then ci=1; fi
  fi
  found=$(awk -F '\t' -v s="$sid" -v c="$cwd" -v r="$root" -v now="$now" -v ci="$ci" -v nf="$nf" '
    function trim(p) { sub(/\/+$/, "", p); return p }
    BEGIN { c = trim(c); if (ci) c = tolower(c); best = ""; bestlen = -1; chat = ""; live = "" }
    NF == 2 && $1 == "live" && live == "" { live = $2 }
    NF == 3 && $1 == "chat" && s != "" && $2 == s { chat = $3 }
    NF == 3 && $1 == "folder" { f = trim($2); if (ci) f = tolower(f); if (f != "" && (c == f || index(c, f "/") == 1) && length(f) > bestlen) { best = $3; bestlen = length(f) } }
    NF == 4 && $1 == "login" && !($2 in has) { ex[$2] = $3; dir[$2] = $4; has[$2] = 1 }
    NF == 4 && $1 == "pass" && !($2 in hasp) { pex[$2] = $3; pf[$2] = $4; hasp[$2] = 1 }
    END {
      a = (chat != "") ? chat : best
      fl = "-"
      if (a == "" && nf != "" && live != "") { a = live; fl = "1" }
      if (a == "" || length(a) > 32 || a !~ /^[A-Za-z0-9][A-Za-z0-9._-]*$/) exit
      d = "-"; f = "-"
      if (fl == "-" && (a in has) && ex[a] ~ /^[0-9]+$/ && length(ex[a]) <= 16 && ex[a] / 1000 > now + 3600 && dir[a] == r "/pinning/" a) d = dir[a]
      if ((a in hasp) && pex[a] ~ /^[0-9]+$/ && length(pex[a]) <= 16 && pex[a] / 1000 > now + 900 && pf[a] == r "/pinning/.passes/" a ".json") f = pf[a]
      if (d == "-" && f == "-") exit
      print a "\t" d "\t" f "\t" fl
    }
  ' "$CLAUDESWITCHER_PINS" 2>/dev/null)
  if [ -n "$found" ]; then
    tab=$(printf '\t')
    account="${found%%"$tab"*}"
    rest="${found#*"$tab"}"
    dir="${rest%%"$tab"*}"
    rest="${rest#*"$tab"}"
    passfile="${rest%%"$tab"*}"
    follow="${rest#*"$tab"}"
    [ "$dir" = "-" ] && dir=""
    [ "$passfile" = "-" ] && passfile=""
    [ "$follow" = "1" ] || follow=""
    followjson=""
    [ -n "$follow" ] && followjson=',"follow":true'
    nl='
'
    sys=$(uname -s 2>/dev/null)
    safe=1
    case "$root" in *"$tab"*|*"$nl"*|*'"'*|*'\'*) safe="" ;; esac

    # The pocket (see the top); best effort: any failure falls back below.
    pocket=""
    pocketjson=""
    if [ -n "$safe" ] && [ -n "$passfile" ] && [ -f "$passfile" ] && [ "$(wc -c < "$passfile")" -le 65536 ] &&
      ! grep -q refreshToken "$passfile" 2>/dev/null && grep -q '"accessToken"' "$passfile" 2>/dev/null &&
      mkdir -p "$root/pinning/.pockets" 2>/dev/null; then
      p="$root/pinning/.pockets/$$"
      # Left by an earlier chat with this pid (a sign-in inside it may not be copied out yet): this chat gets no pocket,
      # and nothing of it is deleted here; the switcher's sweep copies it out and removes it.
      if [ ! -e "$p" ] && [ ! -L "$p" ] && [ ! -e "$p.json" ] && [ ! -L "$p.json" ] && mkdir "$p" 2>/dev/null; then
        ok=""
        kcitem=""
        if [ "$sys" = "Darwin" ]; then
          # Claude Code's name for the pocket's item (and lib/credstore.js's): "Claude Code-credentials-" and 8 hex
          # digits of sha256(the pocket's path, as CLAUDE_SECURESTORAGE_CONFIG_DIR holds it); its account is $USER
          # when that is a plain name, else "claude-code-user".
          h=$(printf '%s' "$p" | shasum -a 256 2>/dev/null | cut -c1-8)
          acct="${USER:-}"
          case "$acct" in ''|*[!A-Za-z0-9._-]*) acct="claude-code-user" ;; esac
          svc="Claude Code-credentials-$h"
          # The pass goes in hex through `security -i`'s input, never on a command line (every process can read
          # those). That line must stay under 4032 characters: a longer pass (one carrying MCP sign-ins) goes through
          # osascript instead, in base64 on its standard input (kc_jxa). If neither works, the chat gets no pocket.
          # An item left by an earlier chat with this pid (its folder already gone) is left as it is: no pocket then.
          # Without -w, `security` prints the item's attributes only, never its secret.
          if [ "${#h}" -eq 8 ] && ! security find-generic-password -a "$acct" -s "$svc" >/dev/null 2>&1; then
            kcitem=1
            wrote=""
            if [ "$(wc -c < "$passfile")" -le 1900 ]; then
              hex=$(od -A n -v -t x1 < "$passfile" 2>/dev/null | tr -d ' \n')
              if [ -n "$hex" ] &&
                printf 'add-generic-password -U -a "%s" -s "%s" -X "%s"\n' "$acct" "$svc" "$hex" | security -i >/dev/null 2>&1; then
                wrote=1
              fi
              hex=""
            else
              b64=$(base64 < "$passfile" 2>/dev/null | tr -d ' \r\n')
              case "$b64" in
                ''|*[!A-Za-z0-9+/=]*) ;;
                *)
                  # printf is the shell's own command (no new process), so the pass is on no command line here either.
                  said=$(printf '{"service":"%s","account":"%s","value":"%s"}' "$svc" "$acct" "$b64" |
                    osascript -l JavaScript -e "$(kc_jxa)" write 2>/dev/null)
                  case "$said" in *'"ok":true'*) wrote=1 ;; esac
                  ;;
              esac
              b64=""
            fi
            if [ -n "$wrote" ] && security find-generic-password -a "$acct" -s "$svc" >/dev/null 2>&1; then
              printf '{}' > "$p/.credentials.json" 2>/dev/null && ok=1
            fi
          fi
        else
          cp "$passfile" "$p/.credentials.tmp" 2>/dev/null && chmod 600 "$p/.credentials.tmp" 2>/dev/null &&
            mv -f "$p/.credentials.tmp" "$p/.credentials.json" 2>/dev/null && ok=1
        fi
        if [ -n "$ok" ] && printf '{"v":1,"account":"%s","at":%s%s}\n' "$account" "$((now * 1000))" "$followjson" > "$p.json.tmp" 2>/dev/null &&
          mv -f "$p.json.tmp" "$p.json" 2>/dev/null; then
          pocket="$p"
        else
          rm -f "$p.json.tmp" "$p.json" 2>/dev/null
          rm -rf "$p" 2>/dev/null
          # A pass that reached the Keychain before a later step failed goes too: nothing else knows this item.
          if [ -n "$kcitem" ]; then security delete-generic-password -a "$acct" -s "$svc" >/dev/null 2>&1; fi
        fi
      fi
    fi

    if [ -n "$pocket" ]; then
      CLAUDE_SECURESTORAGE_CONFIG_DIR="$pocket"
      pocketjson=",\"pocket\":\"$pocket\""
    elif [ -n "$dir" ]; then
      CLAUDE_SECURESTORAGE_CONFIG_DIR="$dir"
    else
      exec "$@"
    fi
    export CLAUDE_SECURESTORAGE_CONFIG_DIR
    # A token in the environment would win over the chat's own login.
    unset CLAUDE_CODE_OAUTH_TOKEN

    # The seat (Linux only, see the top), when there is no pocket; best effort, like the note.
    seat=""
    seatjson=""
    case "$safe$pocket" in
      1)
        if [ "$sys" = "Linux" ] && [ -d "$dir" ] && [ ! -L "$dir" ] && mkdir -p "$root/pinning/.seats" 2>/dev/null; then
          s="$root/pinning/.seats/$$"
          # Left by an earlier chat with this pid: a link is removed (never what it points at), anything else is left alone.
          [ -L "$s" ] && rm -f "$s" 2>/dev/null
          if [ ! -e "$s" ] && [ ! -L "$s" ] && ln -s "$dir" "$s" 2>/dev/null; then
            if [ -L "$s" ] && [ "$(readlink "$s")" = "$dir" ]; then seat="$s"; else [ -L "$s" ] && rm -f "$s" 2>/dev/null; fi
          fi
        fi
        ;;
    esac
    if [ -n "$seat" ]; then
      CLAUDE_SECURESTORAGE_CONFIG_DIR="$seat"
      export CLAUDE_SECURESTORAGE_CONFIG_DIR
      seatjson=",\"seat\":\"$seat\""
    fi

    # The in-use note; best effort, a chat never fails to start because of it.
    inuse="$root/pinning/.inuse"
    if mkdir -p "$inuse" 2>/dev/null; then
      case "$cwd" in
        *"$tab"*|*"$nl"*) cwdjson=null ;;
        *) cwdjson="\"$(printf '%s' "$cwd" | sed 's/\\/\\\\/g; s/"/\\"/g')\"" ;;
      esac
      if [ -n "$sid" ]; then sidjson="\"$sid\""; else sidjson=null; fi
      note="$inuse/$$.json"
      printf '{"v":1,"name":"%s","pid":%s,"sessionId":%s,"cwd":%s,"startedAt":%s%s}\n' \
        "$account" "$$" "$sidjson" "$cwdjson" "$((now * 1000))" "$seatjson$pocketjson$followjson" > "$note.tmp" 2>/dev/null &&
        mv -f "$note.tmp" "$note" 2>/dev/null
      rm -f "$note.tmp" 2>/dev/null
    fi

    # The account's own Remote Control and Artifacts choices, when it has a
    # settings file that looks like a JSON object. Never when Claude Code
    # already passes --settings: a second one would replace its own.
    sf="$root/pinning/$account.settings.json"
    if [ -z "$follow" ] && [ -z "$has_settings" ] && [ -f "$sf" ] && [ "$(wc -c < "$sf")" -le 65536 ]; then
      body=$(tr -d ' \t\r\n' < "$sf")
      case "$body" in
        "{"*"}") set -- "$@" --settings "$sf" ;;
      esac
    fi
  fi
fi

exec "$@"
