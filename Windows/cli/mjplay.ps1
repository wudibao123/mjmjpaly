# MJMJ 命令行播放器（mjplay）
# 参数一律英文，说明为中文；不依赖 Node，只用系统自带 PowerShell。
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ArgList
)

$ErrorActionPreference = 'Stop'
$SearchPort = 31999
$ControlPort = 31997
$CacheDir = Join-Path $env:APPDATA 'MJMJ'
$CacheFile = Join-Path $CacheDir 'cli-last.json'
# 平台由 -P 参数解析出来，空 = 跟服务端当前的平台走
$Platform = ''

# mjplay.cmd 走环境变量传参（powershell.exe 会吞掉 -P 这类开关），这里补回来
if ((-not $ArgList -or $ArgList.Count -eq 0) -and $env:MJPLAY_ARGS) {
  $ArgList = @($env:MJPLAY_ARGS.Trim() -split '\s+' | Where-Object { $_ -ne '' })
}

function Show-Help {
  Write-Host ''
  Write-Host 'mjplay —— MJMJ 命令行点歌（客户端需已启动）'
  Write-Host ''
  Write-Host '用法：'
  Write-Host '  mjplay                     打开菜单：1 随机播放 / 2 搜索'
  Write-Host '  mjplay <歌名> [歌手]       搜索并列出结果，然后输入序号播放（带歌手=精准匹配）'
  Write-Host '  mjplay -s <歌名> [歌手]    只搜索，打印：序号 歌名 歌手 专辑 版权标记 ID'
  Write-Host '  mjplay -p <序号>           播放上一次搜索结果里的第 N 首'
  Write-Host '  mjplay -k <歌曲ID>         按歌曲 ID 直接播放'
  Write-Host '  mjplay -P <平台> [...]     指定平台（可放在任意位置，如 -P kugou）'
  Write-Host '  mjplay platforms           列出所有平台和当前平台'
  Write-Host '  mjplay -h                  显示本帮助'
  Write-Host ''
  Write-Host '平台：netease(默认) / kugou / qishui / bodian / ytmusic / spotify'
  Write-Host ''
  Write-Host '示例：'
  Write-Host '  mjplay'
  Write-Host '  mjplay 晴天 周杰伦'
  Write-Host '  mjplay -P kugou -s 晴天'
  Write-Host '  mjplay -s 前天'
  Write-Host '  mjplay -p 1'
  Write-Host '  mjplay -k kugou:B3A52A7A958BF0AED0EBFBA2E9A818B7'
  Write-Host ''
}

function Get-Platforms {
  $r = Invoke-RestMethod -Uri "http://127.0.0.1:$SearchPort/platforms" -TimeoutSec 8
  return $r
}

function Show-Platforms {
  $r = Get-Platforms
  Write-Host ''
  Write-Host '可用平台（= 当前 =）：'
  foreach ($p in $r.platforms) {
    $mark = if ($p.id -eq $r.current) { '=' } else { ' ' }
    $avail = if ($p.available -eq $false) { '（未就绪）' } else { '' }
    Write-Host ("  {0} {1,-9} {2,-14} {3}{4}" -f $mark, $p.id, $p.name, $p.note, $avail)
  }
  Write-Host ''
}

function Resolve-Platform {
  # 没指定就用服务端当前的平台
  if ($Platform) { return $Platform }
  try { return (Get-Platforms).current } catch { return 'netease' }
}

function Test-Client {
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$ControlPort/ping" -TimeoutSec 3
    if ($r.ok) { return $true }
  } catch { }
  return $false
}

function Get-FeeTag($s) {
  # 多平台统一结构里 fee 已经是「VIP / 付费 / 试听 / 免费」这样的字符串
  if ($s.fee -is [string]) {
    if ($s.fee.Trim()) { return $s.fee.Trim() }
    return '免费'
  }
  $fee = 0
  if ($null -ne $s.fee) { $fee = [int]$s.fee }
  elseif ($s.privilege -and $null -ne $s.privilege.fee) { $fee = [int]$s.privilege.fee }
  switch ($fee) {
    1 { return 'VIP' }
    4 { return '付费专辑' }
    8 { return 'VIP试听' }
    default { return '免费' }
  }
}

function Convert-Track($s) {
  # 新结构（多平台统一）：artists 直接是字符串；网易云老结构是 ar 数组
  $artist = ''
  $album = ''
  $pic = ''
  $dur = 0
  if ($s.ar) {
    $artist = (@($s.ar) | ForEach-Object { $_.name }) -join ' / '
    $album = [string]($s.al.name)
    $pic = [string]($s.al.picUrl)
    $dur = [int64]($s.dt)
  } else {
    $artist = [string]$s.artists
    $album = [string]$s.album
    $pic = [string]$s.pic
    $dur = [int64]$s.duration
  }
  $feeTag = Get-FeeTag $s
  if ($s.fee -is [string] -and $s.fee) { $feeTag = [string]$s.fee }
  return [pscustomobject]@{
    id       = [string]$s.id
    name     = [string]$s.name
    artists  = $artist
    album    = $album
    pic      = $pic
    duration = $dur
    feeTag   = $feeTag
    provider = [string]$s.provider
  }
}

function Read-Input([string]$prompt) {
  if ([Console]::IsInputRedirected) {
    $l = [Console]::In.ReadLine()
    return $l
  }
  return (Read-Host $prompt)
}

function Split-Query([string]$q) {
  $q = ($q -replace '\s+', ' ').Trim()
  $parts = $q -split ' '
  $name = $parts[0]
  $artist = ''
  if ($parts.Count -gt 1) { $artist = ($parts[1..($parts.Count - 1)] -join ' ') }
  return @{ name = $name; artist = $artist }
}

function Search-Songs([string]$kw, [string]$artist) {
  $pid_ = Resolve-Platform
  $u = "http://127.0.0.1:$SearchPort/api/search?platform=" + [uri]::EscapeDataString($pid_) +
       "&keywords=" + [uri]::EscapeDataString($kw) + "&limit=20"
  $r = Invoke-RestMethod -Uri $u -TimeoutSec 30
  if ($r.ok -eq $false) { throw ("搜索失败：" + $r.error) }
  $out = @()
  foreach ($s in @($r.songs)) { if ($s) { $out += (Convert-Track $s) } }
  # 歌名 + 歌手：按歌手做精准过滤（过滤不到就退回全部结果）
  if ($artist) {
    $hit = @($out | Where-Object { $_.artists -like ("*" + $artist + "*") })
    if ($hit.Count -gt 0) { $out = $hit }
  }
  return @($out | Select-Object -First 10)
}

function Play-Random {
  try {
    $pid_ = Resolve-Platform
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$SearchPort/api/random?platform=$([uri]::EscapeDataString($pid_))" -TimeoutSec 30
    $song = $r.song
    if (-not $song) { Write-Host '没取到推荐歌曲，试试 mjplay -s 歌名' -ForegroundColor Yellow; exit 1 }
    $track = Convert-Track $song
    $track.feeTag = '随机'
    Write-Host ("随机到：" + $track.name + " — " + $track.artists) -ForegroundColor Cyan
    Play-Track $track
  } catch {
    Write-Host '随机播放取歌失败：' -NoNewline -ForegroundColor Yellow
    Write-Host $_.Exception.Message -ForegroundColor Yellow
    exit 1
  }
}

function Search-Then-Pick([string]$q) {
  $p = Split-Query $q
  if (-not $p.name) { Write-Host '没有输入歌名' -ForegroundColor Yellow; exit 1 }
  if ($p.artist) { Write-Host ("搜索：" + $p.name + "  歌手：" + $p.artist) -ForegroundColor DarkGray }
  $songs = Search-Songs $p.name $p.artist
  Save-Cache $songs
  Print-Songs $songs
  if (-not $songs -or $songs.Count -eq 0) { exit 1 }
  $line = Read-Input '输入序号播放（直接回车退出）'
  if (-not $line -or $line.Trim() -eq '') { exit 0 }
  $idx = 0
  if (-not [int]::TryParse($line.Trim(), [ref]$idx)) { Write-Host '序号必须是数字' -ForegroundColor Yellow; exit 1 }
  if ($idx -lt 1 -or $idx -gt $songs.Count) { Write-Host '序号超出范围' -ForegroundColor Yellow; exit 1 }
  Play-Track $songs[$idx - 1]
}

function Show-Menu {
  Write-Host ''
  Write-Host ("当前平台：" + (Resolve-Platform)) -ForegroundColor Cyan
  Write-Host '你要执行什么操作？'
  Write-Host '  1. 随机播放'
  Write-Host '  2. 搜索'
  Write-Host '  3. 换个平台'
  Write-Host ''
  $sel = Read-Input '请输入序号'
  if (-not $sel -or $sel.Trim() -eq '') { exit 0 }
  switch ($sel.Trim()) {
    '1' { Play-Random }
    '2' {
      $q = Read-Input '输入歌名（可加空格再输入歌手，如：晴天 周杰伦）'
      if (-not $q -or $q.Trim() -eq '') { Write-Host '没有输入歌名' -ForegroundColor Yellow; exit 1 }
      Search-Then-Pick $q
    }
    '3' {
      Show-Platforms
      $want = Read-Input '输入平台 id（如 kugou，直接回车保持当前）'
      if ($want -and $want.Trim() -ne '') {
        $script:Platform = $want.Trim()
        Write-Host ("已切到：" + $script:Platform) -ForegroundColor Cyan
      }
      Show-Menu
    }
    default { Write-Host '没有这个选项' -ForegroundColor Yellow; exit 1 }
  }
}

function Save-Cache($songs) {
  if (-not (Test-Path -LiteralPath $CacheDir)) { New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null }
  $json = @($songs) | ConvertTo-Json -Depth 4
  Set-Content -LiteralPath $CacheFile -Value $json -Encoding UTF8
}

function Get-Cache {
  if (-not (Test-Path -LiteralPath $CacheFile)) { return @() }
  try {
    $j = Get-Content -LiteralPath $CacheFile -Raw -Encoding UTF8 | ConvertFrom-Json
    return @($j)
  } catch { return @() }
}

function Print-Songs($songs) {
  if (-not $songs -or $songs.Count -eq 0) { Write-Host '没有搜到结果' -ForegroundColor Yellow; return }
  $i = 0
  foreach ($s in $songs) {
    $i++
    $tag = if ($s.feeTag) { $s.feeTag } else { '免费' }
    Write-Host ("{0,2}. {1} — {2} 《{3}》 [{4}]  id={5}" -f $i, $s.name, $s.artists, $s.album, $tag, $s.id)
  }
}

function Play-Track($track) {
  if (-not (Test-Client)) {
    Write-Host 'MJMJ 客户端没有运行，请先启动 MJMJ。' -ForegroundColor Yellow
    exit 2
  }
  if ($track.feeTag -and $track.feeTag -ne '免费') {
    Write-Host ("提示：这首是 {0} 曲目，未登录会员可能只能试听或播放失败。" -f $track.feeTag) -ForegroundColor DarkYellow
  }
  $body = $track | ConvertTo-Json -Compress
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$ControlPort/cli/play" -Method Post -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 15
    Write-Host ("正在播放：{0} — {1}" -f $r.playing, $track.artists) -ForegroundColor Green
    exit 0
  } catch {
    Write-Host ("播放失败：" + $_.Exception.Message) -ForegroundColor Red
    exit 3
  }
}

# ---- 参数解析 ----
$a = @($ArgList)
# -P <平台> 可以出现在任意位置，先摘出来
$rest = @()
for ($i = 0; $i -lt $a.Count; $i++) {
  if ($a[$i] -eq '-P' -or $a[$i] -eq '--platform') {
    if ($i + 1 -lt $a.Count) { $Platform = $a[$i + 1]; $i++ }
    continue
  }
  if ($a[$i] -like '-P=*') { $Platform = $a[$i].Substring(3); continue }
  if ($a[$i] -like '--platform=*') { $Platform = $a[$i].Substring(11); continue }
  $rest += $a[$i]
}
$a = $rest

if ($a.Count -eq 0) {
  Show-Platforms
  Show-Menu
  exit 0
}

switch ($a[0]) {
  '-h' { Show-Help; exit 0 }
  '--help' { Show-Help; exit 0 }
  'platforms' { Show-Platforms; exit 0 }
  'platform' { Show-Platforms; exit 0 }
  '-s' {
    if ($a.Count -lt 2) { Write-Host '缺少搜索关键词' -ForegroundColor Yellow; exit 1 }
    $q = ($a[1..($a.Count - 1)] -join ' ')
    $p = Split-Query $q
    Write-Host ("平台：" + (Resolve-Platform)) -ForegroundColor DarkGray
    if ($p.artist) { Write-Host ("搜索：" + $p.name + "  歌手：" + $p.artist) -ForegroundColor DarkGray }
    $songs = Search-Songs $p.name $p.artist
    Save-Cache $songs
    Print-Songs $songs
    if (-not $songs -or $songs.Count -eq 0) { exit 1 }
    exit 0
  }
  '-p' {
    if ($a.Count -lt 2) { Write-Host '缺少序号' -ForegroundColor Yellow; exit 1 }
    $idx = 0
    if (-not [int]::TryParse([string]$a[1], [ref]$idx)) { Write-Host '序号必须是数字' -ForegroundColor Yellow; exit 1 }
    $songs = @(Get-Cache)
    if ($idx -lt 1 -or $idx -gt $songs.Count) {
      Write-Host '序号超出范围，先执行 mjplay -s <关键词>' -ForegroundColor Yellow
      exit 1
    }
    Play-Track $songs[$idx - 1]
  }
  '-k' {
    if ($a.Count -lt 2) { Write-Host '缺少歌曲 ID' -ForegroundColor Yellow; exit 1 }
    $id = [string]$a[1]
    # 没写平台前缀时补上当前平台（网易云的 id 本来就不带前缀）
    $pfx = Resolve-Platform
    if ($id -notmatch ':' -and $pfx -ne 'netease') { $id = $pfx + ':' + $id }
    $track = $null
    try {
      $d = Invoke-RestMethod -Uri "http://127.0.0.1:$SearchPort/api/track?id=$([uri]::EscapeDataString($id))" -TimeoutSec 30
      if ($d.song) { $track = Convert-Track $d.song }
    } catch { }
    if (-not $track) {
      $track = [pscustomobject]@{ id = $id; name = 'id ' + $id; artists = ''; album = ''; pic = ''; duration = 0; feeTag = ''; provider = '' }
    }
    Play-Track $track
  }
  default {
    Search-Then-Pick ($a -join ' ')
  }
}
