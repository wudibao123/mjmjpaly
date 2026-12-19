# MJMJ 代码签名证书：生成自签名证书 + 安装到本机受信任根/受信任发布者
# 目的：签名后的 EXE/安装包在本机被 Windows Defender 与 SmartScreen 信任，不再拦截启动
$ErrorActionPreference = 'Stop'
$certName = 'MJMJ Player Code Signing'
$pfxPath = Join-Path $PSScriptRoot '..\dist\mjmj-code-sign.pfx'
$outDir = Join-Path $PSScriptRoot '..\dist'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# 1. 生成代码签名证书（3 年有效期）
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=$certName" -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(3)

# 2. 导出 PFX（用于 signtool 签名）
$pwd = ConvertTo-SecureString -String 'MJMJ-CodeSign-2026' -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $pwd -Exportable | Out-Null

# 3. 安装到当前用户受信任根证书颁发机构 + 受信任发布者（本机完全信任该签名）
Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation Cert:\CurrentUser\Root -Exportable | Out-Null
Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation Cert:\CurrentUser\TrustedPublisher -Exportable | Out-Null

"PFX=$pfxPath"
"CERT_THUMB=$($cert.Thumbprint)"
"CERT_INSTALLED_OK"
