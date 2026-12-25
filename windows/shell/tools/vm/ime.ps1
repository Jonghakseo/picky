# enable: puts the Microsoft Korean IME first for the signed-in user. restore: puts the saved list back.
param([string]$Op)
$file = 'C:\probe\ime-saved.txt'; $tip = '0412:{A028AE76-01B1-46C2-99C4-ACD9858AE02F}{B5FE1F02-D5F2-4445-9C03-C568F23C99A1}'
$l = Get-WinUserLanguageList; $ko = $l | Where-Object LanguageTag -like 'ko*' | Select-Object -First 1
if ($Op -eq 'enable') { if (-not (Test-Path $file)) { Set-Content $file ($ko.InputMethodTips -join "`n") }; $ko.InputMethodTips.Clear(); [void]$ko.InputMethodTips.Add($tip) }
if ($Op -eq 'restore' -and (Test-Path $file)) { $ko.InputMethodTips.Clear(); foreach ($t in Get-Content $file) { [void]$ko.InputMethodTips.Add($t) }; Remove-Item $file }
Set-WinUserLanguageList $l -Force -WarningAction SilentlyContinue; Start-Sleep 2
'tips now: ' + ((Get-WinUserLanguageList | ForEach-Object { $_.InputMethodTips }) -join ' | ')
