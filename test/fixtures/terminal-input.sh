#!/usr/bin/env bash
# A full-screen terminal client in the disposable desktop test account.
# Leave the normal screen and the caller's terminal modes intact on exit.
set -euo pipefail
export LC_ALL=C
original=$(stty -g)
read -r rows cols < <(stty size)
restore() {
  printf '\e[?1006l\e[?1000l\e[?1l\e[?25h\e[?1049l'
  stty "$original"
}
trap restore EXIT
stty raw -echo
printf '\e[?1049h\e[?25l\e[?1h\e[2J\e[Hraw-ready'
IFS= read -r -N 5 -t 10 keys
[[ $keys == $'\eOA\001\002' ]]
printf '\r\nraw-keys'
wait_size() {
  local step height width
  for ((step=0;step<200;step++)); do
    read -r height width < <(stty size)
    if [[ $1 == shrink ]]; then
      if ((height < rows && width < cols)); then return 0; fi
    elif ((height == rows && width == cols)); then
      return 0
    fi
    sleep 0.04
  done
  return 1
}
wait_size shrink
printf '\r\nraw-smaller'
wait_size restore
printf '\e[?1000h\e[?1006h\r\nsgr-ready'
IFS= read -r -d M -t 10 down
IFS= read -r -d m -t 10 up
[[ $down == $'\e[<0;'* && $up == "$down" ]]
printf '\e[?1006l\r\nbinary-ready'
# At column 96 or later, X10 mouse coordinates use a byte above 0x7f.
# UTF-8 encoding that byte would corrupt both the position and the release.
IFS= read -r -N 12 -t 10 bytes
[[ ${bytes:0:4} == $'\e[M ' && ${bytes:6:4} == $'\e[M#' ]]
[[ ${bytes:4:2} == "${bytes:10:2}" ]]
(( $(printf '%d' "'${bytes:4:1}") >= 128 ))
restore
trap - EXIT
printf 'raw-finished\n'
