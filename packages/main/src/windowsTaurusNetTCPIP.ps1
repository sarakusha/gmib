function Get-GmibUsbIdentity($adapter) {
    $id = [string]$adapter.PnPDeviceID
    # This is the observed Taurus RK356x USB family, not proof of a Taurus product.
    if ($id -notmatch '^USB\\VID_2207&PID_0013(?:&MI_[0-9A-F]{2})?\\') { return }
    $compatible = @(Get-PnpDeviceProperty -InstanceId $id -KeyName 'DEVPKEY_Device_CompatibleIds' -ErrorAction SilentlyContinue)
    $service = @(Get-PnpDeviceProperty -InstanceId $id -KeyName 'DEVPKEY_Device_Service' -ErrorAction SilentlyContinue)
    $isRndis = @($compatible | ForEach-Object { $_.Data } | Where-Object { $_ -match '^USB\\Class_E0&SubClass_01&Prot_03$' }).Count -gt 0
    $isRndis = $isRndis -or @($service | Where-Object { $_.Data -match '^RNDISMP(6)?$' }).Count -gt 0
    if (-not $isRndis) { return }
    for ($depth = 0; $depth -lt 6; $depth++) {
        # Generated location IDs contain '&'; do not treat them as USB serial numbers.
        if ($id -match '^USB\\VID_2207&PID_0013\\([A-Z0-9_-]{4,64})$') {
            return [pscustomobject]@{ deviceId = $id.ToUpperInvariant(); serialNumber = $Matches[1].ToUpperInvariant() }
        }
        $parent = Get-PnpDeviceProperty -InstanceId $id -KeyName 'DEVPKEY_Device_Parent' -ErrorAction SilentlyContinue
        if (-not $parent -or -not $parent.Data -or $parent.Data -eq $id) { return }
        $id = [string]$parent.Data
    }
}

function Get-GmibTaurusAdapters($networkAdapters = @(Get-NetAdapter), $routes = @()) {
    foreach ($adapter in $networkAdapters) {
        if ($adapter.Status -ne 'Up') { continue }
        $identity = Get-GmibUsbIdentity $adapter
        if (-not $identity) { continue }
        $ip = Get-NetIPInterface -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
        # IPv4 may not have appeared yet, or the USB adapter may have just disconnected.
        if (-not $ip) { continue }
        $dns = Get-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
        [pscustomobject]@{
            deviceId = $identity.deviceId
            serialNumber = $identity.serialNumber
            interfaceAlias = [string]$adapter.Name
            interfaceIndex = [int]$adapter.ifIndex
            interfaceGuid = [string]$adapter.InterfaceGuid
            defaultRoutes = @($routes | Where-Object { $_.InterfaceIndex -eq $adapter.ifIndex } | ForEach-Object {
                [pscustomobject]@{ nextHop = [string]$_.NextHop; metric = [int]$_.RouteMetric }
            })
            dnsServers = @($dns.ServerAddresses | Where-Object { $_ })
            protection = $(switch ([string]$ip.IgnoreDefaultRoutes) {
                'Enabled' { 'enabled' }
                'Disabled' { 'missing' }
                default { 'unknown' }
            })
        }
    }
}

function Set-GmibIgnoreDefaultRoutes([int]$index) {
    Set-NetIPInterface -InterfaceIndex $index -AddressFamily IPv4 -IgnoreDefaultRoutes Enabled
}

#region Task Scheduler configuration
function Get-GmibNetworkStatus {
    $networkAdapters = @(Get-NetAdapter)
    $routes = @(Get-NetRoute -AddressFamily IPv4 -PolicyStore ActiveStore | Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' })
    $adapters = @(Get-GmibTaurusAdapters $networkAdapters $routes)
    $hasOtherDefaultRoute = $false
    if ($adapters.Count) {
        foreach ($other in $networkAdapters) {
            if ($other.Status -ne 'Up' -or $other.ifIndex -in $adapters.interfaceIndex -or
                $other.ifIndex -notin $routes.InterfaceIndex) { continue }
            # A default route can remain listed even when Windows ignores it.
            $ip = Get-NetIPInterface -InterfaceIndex $other.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
            if ($ip.IgnoreDefaultRoutes -eq 'Disabled') {
                $hasOtherDefaultRoute = $true
                break
            }
        }
    }
    return @{ adapters = $adapters; hasOtherDefaultRoute = $hasOtherDefaultRoute }
}

function Write-GmibTaurusStatus {
    Get-GmibTaurusStatus | ConvertTo-Json -Depth 6
}
