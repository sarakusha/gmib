# Shared by GMIB and the copyable administrator script. No aliases/indices are persisted.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = (New-Object System.Text.UTF8Encoding($false))

function Test-GmibAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]$identity
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

#region Network provider

function Resolve-GmibTaurusAdapter([string]$deviceId) {
    $matches = @(Get-GmibTaurusAdapters | Where-Object { $_.deviceId -eq $deviceId })
    if ($matches.Count -ne 1) { throw 'USB device is missing or ambiguous. Reconnect and check again.' }
    return $matches[0]
}

function Assert-GmibSameAdapter($expected) {
    $current = Resolve-GmibTaurusAdapter $expected.deviceId
    if ($current.interfaceGuid -ne $expected.interfaceGuid -or $current.interfaceIndex -ne $expected.interfaceIndex) {
        throw 'USB adapter changed during the operation. Check again.'
    }
    return $current
}

function Repair-GmibTaurusRoute([string]$deviceId) {
    if (-not (Test-GmibAdministrator)) { throw 'Run this command in PowerShell as administrator.' }
    $adapter = Resolve-GmibTaurusAdapter $deviceId
    $current = Assert-GmibSameAdapter $adapter
    if ($current.protection -eq 'enabled') { return }
    if ($current.protection -ne 'missing') { throw 'Could not read IgnoreDefaultRoutes. Check the adapter again.' }

    # Windows can keep the DHCP default in ActiveStore even though it ignores it.
    Set-GmibIgnoreDefaultRoutes $current.interfaceIndex $current
    $after = Assert-GmibSameAdapter $adapter
    if ($after.protection -ne 'enabled') { throw 'Could not verify IgnoreDefaultRoutes. Check the adapter again.' }
}

#region Event repair
function Invoke-GmibTaurusEventRepair([string]$deviceId) {
    # Boot/network events can precede the adapter and its IPv4 interface.
    for ($retry = 0; $retry -lt 6; $retry++) {
        try {
            $matches = @(Get-GmibTaurusAdapters | Where-Object { $_.deviceId -eq $deviceId })
            if ($matches.Count -eq 1) {
                Repair-GmibTaurusRoute $deviceId
                return
            }
        } catch {
            if ($retry -eq 5) { throw }
        }
        if ($retry -lt 5) { Start-Sleep -Seconds 3 }
    }
}

#region Task Scheduler configuration

function Get-GmibTaurusStatus {
    $network = Get-GmibNetworkStatus
    $adapters = $network.adapters
    try {
        $scheduler = Connect-GmibTaskScheduler
        $folder = $scheduler.GetFolder('\')
        foreach ($adapter in $adapters) {
            try {
                $task = Get-GmibAutomaticTask $folder (Get-GmibTaskName $adapter.deviceId)
                if (-not $task -or (Test-GmibManagedTask $task $adapter.deviceId)) {
                    $enabled = [bool]($task -and $task.Enabled)
                    if ($adapter -is [hashtable]) { $adapter.autoEnabled = $enabled }
                    else { $adapter | Add-Member -MemberType NoteProperty -Name autoEnabled -Value $enabled }
                }
            } catch { # A task that cannot be read has unknown status.
            }
        }
    } catch { # Task Scheduler may be unavailable; route diagnostics still work.
    }
    @{
        supported = $true
        elevated = (Test-GmibAdministrator)
        platform = 'win32'
        hasOtherDefaultRoute = $network.hasOtherDefaultRoute
        adapters = $adapters
    }
}

function Connect-GmibTaskScheduler {
    $scheduler = New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    return $scheduler
}

function Get-GmibTaskName([string]$deviceId) {
    if ($deviceId -notmatch '^USB\\VID_2207&PID_0013\\([A-Z0-9_-]{4,64})\z') { throw 'Invalid Taurus USB identity.' }
    return 'GMIB-Taurus-' + $Matches[1]
}

function Get-GmibTaskDescription([string]$deviceId) {
    return 'GMIB Taurus USB route protection on connection: ' + $deviceId
}

function Get-GmibAutomaticTask($folder, [string]$name) {
    try { return $folder.GetTask($name) }
    catch {
        # COM can wrap the HRESULT in one or more PowerShell exceptions.
        for ($cause = $_.Exception; $cause; $cause = $cause.InnerException) {
            # .NET 3.5 does not expose Exception.HResult publicly.
            if ($cause -is [IO.FileNotFoundException] -or $cause.HResult -eq -2147024894 -or
                $cause.ErrorCode -eq -2147024894) { return } # ERROR_FILE_NOT_FOUND
        }
        throw
    }
}

function Test-GmibManagedTask($task, [string]$deviceId) {
    # OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION. Require a
    # protected SYSTEM-owned DACL and each of the three explicit grants.
    $descriptor = [string]$task.GetSecurityDescriptor(5)
    if ($descriptor -notmatch '^O:(?:SY|S-1-5-18)D:P(?:AI)?((?:\([^()]+\)){3})\z') { return $false }
    $entries = @([regex]::Matches($Matches[1], '\([^()]+\)') | ForEach-Object { $_.Value })
    return ($entries -match '^\(A;;(?:FA|0x0*1f01ff);;;(?:SY|S-1-5-18)\)$').Count -eq 1 -and
        ($entries -match '^\(A;;(?:FA|0x0*1f01ff);;;(?:BA|S-1-5-32-544)\)$').Count -eq 1 -and
        ($entries -match '^\(A;;(?:FR|0x0*120089);;;(?:BU|S-1-5-32-545)\)$').Count -eq 1 -and
        $task.Definition.RegistrationInfo.Description -ceq (Get-GmibTaskDescription $deviceId)
}

function New-GmibAutomaticTaskXml([string]$deviceId, [string]$encodedCommand) {
    if ($encodedCommand -cnotmatch '^[A-Za-z0-9+/]+={0,2}\z') { throw 'Invalid Taurus task action.' }
    $executable = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
    $command = [Security.SecurityElement]::Escape($executable)
    $description = [Security.SecurityElement]::Escape((Get-GmibTaskDescription $deviceId))
    $subscription = [Security.SecurityElement]::Escape('<QueryList><Query Id="0" Path="Microsoft-Windows-NetworkProfile/Operational"><Select Path="Microsoft-Windows-NetworkProfile/Operational">*[System[Provider[@Name="Microsoft-Windows-NetworkProfile"] and EventID=10000]]</Select></Query></QueryList>')
    return @"
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>$description</Description></RegistrationInfo>
  <Triggers>
    <BootTrigger><Enabled>true</Enabled></BootTrigger>
    <EventTrigger><Enabled>true</Enabled><Subscription>$subscription</Subscription></EventTrigger>
  </Triggers>
  <Principals><Principal id="System"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <Enabled>false</Enabled>
    <ExecutionTimeLimit>PT45S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="System"><Exec><Command>$command</Command><Arguments>-NoLogo -NoProfile -NonInteractive -EncodedCommand $encodedCommand</Arguments></Exec></Actions>
</Task>
"@
}

function Set-GmibTaurusAutomatic([string]$deviceId, [bool]$enabled, [string]$encodedCommand = '') {
    if (-not (Test-GmibAdministrator)) { throw 'Run this command in PowerShell as administrator.' }
    $name = Get-GmibTaskName $deviceId
    $scheduler = Connect-GmibTaskScheduler
    $folder = $scheduler.GetFolder('\')
    $task = Get-GmibAutomaticTask $folder $name
    if ($task -and -not (Test-GmibManagedTask $task $deviceId)) { throw 'The task name is already in use or the task has unexpected permissions.' }

    if ($enabled) {
        $null = Resolve-GmibTaurusAdapter $deviceId
        if (-not $task) {
            $xml = New-GmibAutomaticTaskXml $deviceId $encodedCommand
            $descriptor = 'O:SYG:SYD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;BU)'
            # TASK_CREATE | TASK_DONT_ADD_PRINCIPAL_ACE; TASK_LOGON_SERVICE_ACCOUNT.
            # A colliding task is never overwritten, even if created after the lookup.
            $task = $folder.RegisterTask($name, $xml, 18, 'S-1-5-18', $null, 5, $descriptor)
            if (-not (Test-GmibManagedTask $task $deviceId)) { throw 'Could not verify the new task permissions.' }
        }
        $task.Enabled = $true
        $null = $task.Run($null)
    } elseif ($task) {
        $task.Enabled = $false
        $task.Stop(0)
        $folder.DeleteTask($name, 0)
    }
}

#endregion
