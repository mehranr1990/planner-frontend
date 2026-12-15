param([switch]$Prompt)

$qaNames = @('API_LIVE_EMAIL', 'API_LIVE_PASSWORD', 'API_LIVE_SECOND_EMAIL', 'API_LIVE_SECOND_PASSWORD')
if ($Prompt) {
    foreach ($qaName in $qaNames) {
        if ($qaName -match 'PASSWORD$') {
            $qaSecure = Read-Host $qaName -AsSecureString
            $qaPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($qaSecure)
            try { [Environment]::SetEnvironmentVariable($qaName, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($qaPointer), 'Process') }
            finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($qaPointer); $qaSecure.Dispose() }
        } else {
            [Environment]::SetEnvironmentVariable($qaName, (Read-Host $qaName), 'Process')
        }
    }
}
$qaValues = @{}
foreach ($qaName in $qaNames) {
    $qaValue = [Environment]::GetEnvironmentVariable($qaName, 'Process')
    if ([string]::IsNullOrWhiteSpace($qaValue)) { throw "Missing process environment variable: $qaName" }
    $qaValues[$qaName] = $qaValue
}
$qaPipe = [IO.Pipes.NamedPipeClientStream]::new('.', 'planexa-personal-qa-env', [IO.Pipes.PipeDirection]::Out)
try {
    $qaPipe.Connect(10000)
    $qaWriter = [IO.StreamWriter]::new($qaPipe)
    $qaWriter.WriteLine(($qaValues | ConvertTo-Json -Compress))
    $qaWriter.Flush()
    Write-Host 'QA environment handed off in memory; no credential file written.'
} finally {
    if ($qaWriter) { $qaWriter.Dispose() }
    $qaPipe.Dispose()
    $qaValues.Clear()
    $qaValue = $null
}
