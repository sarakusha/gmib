# Windows 7 / Windows PowerShell 2.0. Read the actual IP Helper flag, not
# translated netsh labels or the presence of a DHCP route in the routing table.
if (-not ('GmibTaurusWin7' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class GmibTaurusWin7 {
    // netioapi.h: sizeof and offsetof(MIB_IPINTERFACE_ROW, ...) on Windows x64.
    [StructLayout(LayoutKind.Explicit, Size=168)]
    private struct Row {
        [FieldOffset(0)] public ushort Family;
        [FieldOffset(16)] public uint InterfaceIndex;
        [FieldOffset(166)] public byte DisableDefaultRoutes;
    }
    [DllImport("iphlpapi.dll")]
    private static extern uint GetIpInterfaceEntry(ref Row row);
    public static string Protection(uint index) {
        Row row = new Row();
        row.Family = 2; // AF_INET
        row.InterfaceIndex = index;
        if (index == 0 || GetIpInterfaceEntry(ref row) != 0) return "unknown";
        return row.DisableDefaultRoutes != 0 ? "enabled" : "missing";
    }
    [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)]
    private static extern uint CM_Locate_DevNodeW(out uint node, string id, uint flags);
    [DllImport("cfgmgr32.dll")]
    private static extern uint CM_Get_Parent(out uint parent, uint node, uint flags);
    [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)]
    private static extern uint CM_Get_Device_IDW(uint node, StringBuilder id, uint length, uint flags);
    public static string Parent(string id) {
        uint node, parent;
        StringBuilder text = new StringBuilder(200);
        if (CM_Locate_DevNodeW(out node, id, 0) != 0 ||
            CM_Get_Parent(out parent, node, 0) != 0 ||
            CM_Get_Device_IDW(parent, text, (uint)text.Capacity, 0) != 0) return null;
        return text.ToString();
    }
}
'@
}

function Get-GmibWin7Adapters {
    Get-WmiObject Win32_NetworkAdapter -Filter 'NetConnectionStatus=2'
}

function Get-GmibWin7IP($index) {
    Get-WmiObject Win32_NetworkAdapterConfiguration -Filter "InterfaceIndex=$index AND IPEnabled=TRUE"
}

function Get-GmibProtection($index) { [GmibTaurusWin7]::Protection($index) }

function Get-GmibUsbParent($id) { [GmibTaurusWin7]::Parent($id) }

function Get-GmibTaurusAdapters($networkAdapters = @(Get-GmibWin7Adapters), $routes = @()) {
    foreach ($adapter in $networkAdapters) {
        $id = [string]$adapter.PNPDeviceID
        if ($adapter.NetConnectionStatus -ne 2 -or !$adapter.GUID -or !$adapter.InterfaceIndex) { continue }
        if ($id -notmatch '^USB\\VID_2207&PID_0013(?:&MI_[0-9A-F]{2})?\\' -or
            $adapter.ServiceName -notmatch '^(?:usb_rndis[x6]?|rndismp[x6]?)$') { continue }
        if ($id -match '&MI_') { $id = Get-GmibUsbParent $id }
        if (!$id -or $id -notmatch '^USB\\VID_2207&PID_0013\\([A-Z0-9_-]{4,64})\z') { continue }
        $serial = $Matches[1].ToUpperInvariant()
        $index = [int]$adapter.InterfaceIndex
        $ip = Get-GmibWin7IP $index
        if (!$ip -or $ip.SettingID -ne $adapter.GUID) { continue }
        $protection = Get-GmibProtection $index
        if ($protection -eq 'unknown' -and !@($ip.IPAddress -match '^\d+\.').Count) { continue }
        @{
            deviceId = $id.ToUpperInvariant()
            serialNumber = $serial
            interfaceAlias = [string]$adapter.NetConnectionID
            interfaceIndex = $index
            interfaceGuid = [string]$adapter.GUID
            defaultRoutes = @($routes | Where-Object { $_.InterfaceIndex -eq $index } | ForEach-Object {
                @{ nextHop = [string]$_.NextHop; metric = [int]$_.Metric1 }
            })
            dnsServers = @($ip.DNSServerSearchOrder | Where-Object { $_ -match '^\d+\.' })
            protection = $protection
        }
    }
}

function Invoke-GmibNetsh([int]$index, [string]$store) {
    $netsh = [IO.Path]::Combine([Environment]::SystemDirectory, 'netsh.exe')
    $result = & $netsh interface ipv4 set interface $index ignoredefaultroutes=enabled "store=$store"
    if ($LASTEXITCODE -ne 0) { throw "netsh ($store) failed: $result" }
}

function Set-GmibIgnoreDefaultRoutes([int]$index, $adapter) {
    # On Windows 7 writing the persistent store alone leaves the active flag unchanged.
    foreach ($store in @('persistent', 'active')) {
        if ($store -eq 'active') { $null = Assert-GmibSameAdapter $adapter }
        Invoke-GmibNetsh $index $store
    }
}

#region Task Scheduler configuration
function Get-GmibWin7Routes {
    Get-WmiObject Win32_IP4RouteTable -Filter "Destination='0.0.0.0' AND Mask='0.0.0.0'"
}

function Get-GmibNetworkStatus {
    $networkAdapters = @(Get-GmibWin7Adapters)
    $routes = @(Get-GmibWin7Routes)
    $adapters = @(Get-GmibTaurusAdapters $networkAdapters $routes)
    $hasOther = $false
    if ($adapters.Count) {
        $gateways = @($routes | ForEach-Object { $_.InterfaceIndex })
        foreach ($other in $networkAdapters) {
            if ($other.NetConnectionStatus -ne 2 -or $other.PNPDeviceID -match '^USB\\VID_2207&PID_0013' -or
                $gateways -notcontains $other.InterfaceIndex) { continue }
            if ((Get-GmibProtection $other.InterfaceIndex) -eq 'missing') { $hasOther = $true; break }
        }
    }
    return @{ adapters = $adapters; hasOtherDefaultRoute = $hasOther }
}

# Windows PowerShell 2 wraps pipeline results in PSObject. The .NET serializer
# would follow PSObject members recursively. Encode only the status schema types.
function ConvertTo-GmibJson($value) {
    if ($value -is [hashtable]) {
        $entries = foreach ($key in $value.Keys) {
            $serializer.Serialize([string]$key) + ':' + (ConvertTo-GmibJson $value[$key])
        }
        return '{' + ($entries -join ',') + '}'
    }
    if ($value -is [array]) {
        $items = foreach ($item in $value) { ConvertTo-GmibJson $item }
        return '[' + ($items -join ',') + ']'
    }
    if ($value -is [bool]) { return $value.ToString().ToLowerInvariant() }
    if ($value -is [int]) { return [string]$value }
    if ($value -is [string]) { return $serializer.Serialize([string]$value) }
    throw 'Unexpected USB status value.'
}

function Write-GmibTaurusStatus {
    $null = [Reflection.Assembly]::LoadWithPartialName('System.Web.Extensions')
    $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    [Console]::WriteLine((ConvertTo-GmibJson (Get-GmibTaurusStatus)))
}
