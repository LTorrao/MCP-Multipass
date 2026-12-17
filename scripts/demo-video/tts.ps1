param(
  [Parameter(Mandatory = $true)][string]$TextPath,
  [Parameter(Mandatory = $true)][string]$WavPath,
  [string]$Voice = "Microsoft Zira Desktop",
  [int]$Rate = 0
)

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice($Voice)
$synth.Rate = $Rate
$text = Get-Content -Raw -Encoding UTF8 -Path $TextPath
$synth.SetOutputToWaveFile($WavPath)
$synth.Speak($text.Trim())
$synth.Dispose()
