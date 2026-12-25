# "The other app": a window as large as the screen with a text field, whose clicks and text end up in a file the check reads.
param([string]$Out)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace P -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);'
[void][P.U]::SetProcessDpiAwarenessContext([IntPtr](-4))
$form = New-Object System.Windows.Forms.Form
$form.Text = 'picky-check-peer'; $form.FormBorderStyle = 'None'; $form.StartPosition = 'Manual'; $form.BackColor = 'LightSteelBlue'; $form.ShowInTaskbar = $true
$form.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$field = New-Object System.Windows.Forms.TextBox
$field.Bounds = New-Object System.Drawing.Rectangle 60, 20, 700, 60
$form.Controls.Add($field)
$script:clicks = 0
function Save { [System.IO.File]::WriteAllText($Out, (ConvertTo-Json -Compress @{ clicks = $script:clicks; text = $field.Text; handle = [int64]$form.Handle })) }
$form.Add_MouseDown({ $script:clicks++; Save })
$field.Add_TextChanged({ Save })
$form.Add_Shown({ $form.Activate(); $field.Focus(); Save })
[System.Windows.Forms.Application]::Run($form)
