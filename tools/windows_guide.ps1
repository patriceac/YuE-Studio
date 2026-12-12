param([string]$Destination, [int]$Rate)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    $synth.SetOutputToNull()
    $voices = $synth.GetInstalledVoices() | Where-Object Enabled | ForEach-Object { $_.VoiceInfo }
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new($Rate, 'Sixteen', 'Mono')
    $items = [Console]::In.ReadToEnd() | ConvertFrom-Json
    foreach ($item in $items) {
        $voice = $voices | Where-Object { $_.Culture.TwoLetterISOLanguageName -eq $item.lang } |
            Sort-Object { $_.Gender.ToString() -ne $item.gender } | Select-Object -First 1
        if (!$voice) { continue }
        $synth.SelectVoice($voice.Name)
        $synth.SetOutputToWaveFile((Join-Path $Destination "$($item.id).wav"), $format)
        $synth.Speak([string]$item.word)
        $synth.SetOutputToNull()
    }
} finally {
    $synth.Dispose()
}
