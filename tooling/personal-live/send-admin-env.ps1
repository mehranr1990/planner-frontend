param([switch]$OtpOnly)

$adminValues = @{}
$adminSecret = $null
$adminPointer = [IntPtr]::Zero
$adminPipe = $null
$adminWriter = $null
try {
    if ($OtpOnly) {
        $adminKey = 'ADMIN_DIAG_OTP'
        $adminSecret = Read-Host 'Current Admin authenticator code' -AsSecureString
    } else {
        $adminValues['ADMIN_DIAG_EMAIL'] = Read-Host 'Admin email'
        $adminKey = 'ADMIN_DIAG_PASSWORD'
        $adminSecret = Read-Host 'Admin password (hidden)' -AsSecureString
    }
    $adminPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($adminSecret)
    $adminValues[$adminKey] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($adminPointer)
    $adminPipe = [IO.Pipes.NamedPipeClientStream]::new('.', 'planexa-admin-readonly-env', [IO.Pipes.PipeDirection]::Out)
    $adminPipe.Connect(10000)
    $adminWriter = [IO.StreamWriter]::new($adminPipe)
    $adminWriter.WriteLine(($adminValues | ConvertTo-Json -Compress))
    $adminWriter.Flush()
    Write-Host 'Admin login input handed off in memory; no credential file written.'
} finally {
    if ($adminWriter) { $adminWriter.Dispose() }
    if ($adminPipe) { $adminPipe.Dispose() }
    if ($adminPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($adminPointer) }
    if ($adminSecret) { $adminSecret.Dispose() }
    $adminValues.Clear()
}
