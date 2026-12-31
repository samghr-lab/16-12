# VeloLab (T2) configuration. DATA ONLY: no secrets, no commands. [UNRUN: planned, not executed anywhere]
# Numbers marked (estimate) were NOT measured; the owner's host decides what really fits.
@{
  Domain  = @{ Fqdn = 'velo-lab.test'; NetBios = 'VELOLAB'; DcPlacement = 'one AD site, one subnet' }
  Network = @{ Switch = 'velolab-int'; Subnet = '10.20.0'; Prefix = 24; Gateway = '10.20.0.1'; NatName = 'velolab-nat' }
  HostReserveRamGb = 4          # (estimate) left for the Hyper-V host itself
  GoldenImagesGb   = 100        # (estimate) two sysprepped golden VHDX files
  DiskFactor       = 0.5        # (estimate) differencing disks use about half of the nominal size

  Profiles = @{
    'host-32gb' = @{ Vms = @('DC1','DC2','SRV-INFRA','W11-01','W11-02','W11-03','W11-WG') }
    'host-16gb' = @{ Vms = @('DC1','SRV-INFRA','W11-01','W11-WG') }
  }

  # Os: Server2025 | Win11.  Tpm = virtual TPM (Gen2 VM + key protector).  Domain = domain-joined.
  Vms = @(
    @{ Name='DC1';       Role='dc-primary';  Os='Server2025'; Cpu=2; RamStartGb=2; RamMaxGb=4; DiskGb=60;  Ip='10.20.0.10'; Tpm=$false; Domain=$true; Ou='Domain Controllers' }
    @{ Name='DC2';       Role='dc-replica';  Os='Server2025'; Cpu=2; RamStartGb=2; RamMaxGb=4; DiskGb=60;  Ip='10.20.0.11'; Tpm=$false; Domain=$true; Ou='Domain Controllers' }
    @{ Name='SRV-INFRA'; Role='dhcp-file-print'; Os='Server2025'; Cpu=2; RamStartGb=2; RamMaxGb=4; DiskGb=80; Ip='10.20.0.20'; Tpm=$false; Domain=$true; Ou='Servers' }
    @{ Name='W11-01';    Role='client';      Os='Win11';      Cpu=2; RamStartGb=4; RamMaxGb=6; DiskGb=64;  Ip='dhcp';        Tpm=$true;  Domain=$true; Ou='Workstations/Finance' }
    @{ Name='W11-02';    Role='client';      Os='Win11';      Cpu=2; RamStartGb=4; RamMaxGb=6; DiskGb=64;  Ip='dhcp';        Tpm=$true;  Domain=$true; Ou='Workstations/Sales' }
    @{ Name='W11-03';    Role='client-kiosk'; Os='Win11';     Cpu=2; RamStartGb=4; RamMaxGb=6; DiskGb=64;  Ip='dhcp';        Tpm=$true;  Domain=$true; Ou='Workstations/Kiosk' }
    @{ Name='W11-WG';    Role='client-workgroup'; Os='Win11'; Cpu=2; RamStartGb=4; RamMaxGb=6; DiskGb=64;  Ip='dhcp';        Tpm=$true;  Domain=$false; Ou='' }
  )

  # Departments drive OUs, groups and the user generator (Weight = share of users).
  Departments = @(
    @{ Name='Finance'; Weight=12 }, @{ Name='Sales'; Weight=22 }, @{ Name='HR'; Weight=6 },
    @{ Name='IT'; Weight=8 }, @{ Name='Operations'; Weight=30 }, @{ Name='Support'; Weight=14 }, @{ Name='Management'; Weight=8 }
  )
  RestrictedComputers = @('W11-01')   # members of G-Restricted-Devices (security filtering target)
  OuTree = @('Workstations','Workstations/Finance','Workstations/Sales','Workstations/Kiosk','Servers','Users','Groups','ServiceAccounts','Admins')

  # GPOs with DELIBERATE conflicts. Registry values and paths are (unverified): confirm each with gpresult AND the real effect in T2.
  Gpos = @(
    @{ Name='GPO-Domain-Baseline'; LinkTo='DOMAIN'; Enforced=$false; Settings=@(
         @{ Key='HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; Name='InactivityTimeoutSecs'; Type='DWord'; Value=900 } ) }
    @{ Name='GPO-Workstations-Lock'; LinkTo='Workstations'; Enforced=$false; Settings=@(
         @{ Key='HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; Name='InactivityTimeoutSecs'; Type='DWord'; Value=600 } ) }
    @{ Name='GPO-Finance-Strict'; LinkTo='Workstations/Finance'; Enforced=$false; Settings=@(
         @{ Key='HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; Name='InactivityTimeoutSecs'; Type='DWord'; Value=300 } ) }
    @{ Name='GPO-Sales-Relaxed'; LinkTo='Workstations/Sales'; Enforced=$false; Settings=@(
         @{ Key='HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'; Name='InactivityTimeoutSecs'; Type='DWord'; Value=1800 } ) }
    @{ Name='GPO-Enforced-Security'; LinkTo='DOMAIN'; Enforced=$true; Settings=@(
         @{ Key='HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; Name='NoAutoUpdate'; Type='DWord'; Value=0 } ) }
    @{ Name='GPO-Kiosk-NoAutoUpdate'; LinkTo='Workstations/Kiosk'; Enforced=$false; Settings=@(
         @{ Key='HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'; Name='NoAutoUpdate'; Type='DWord'; Value=1 } ) }
    @{ Name='GPO-USB-Restricted'; LinkTo='Workstations'; Enforced=$false; SecurityFilterGroup='G-Restricted-Devices'; Settings=@(
         @{ Key='HKLM\SOFTWARE\Policies\Microsoft\Windows\RemovableStorageDevices\{53f5630d-b6bf-11d0-94f2-00a0c91efb8b}'; Name='Deny_Write'; Type='DWord'; Value=1 } ) }
  )

  # What the lab must SHOW (gpresult / registry on the client) once it exists. These are predictions, not results.
  GpoExpectations = @(
    @{ Computer='W11-01'; Setting='InactivityTimeoutSecs'; Expect=300;  Why='Finance GPO is linked closest to the computer; domain GPO is not enforced (last writer wins by LSDOU)' }
    @{ Computer='W11-02'; Setting='InactivityTimeoutSecs'; Expect=1800; Why='Sales GPO is closest and nothing enforces the domain value (the intended conflict: 900 vs 600 vs 1800)' }
    @{ Computer='W11-03'; Setting='InactivityTimeoutSecs'; Expect=600;  Why='Kiosk OU has no lock GPO; the Workstations GPO (600) beats the domain GPO (900)' }
    @{ Computer='W11-01'; Setting='NoAutoUpdate'; Expect=0; Why='Enforced domain GPO beats lower links' }
    @{ Computer='W11-03'; Setting='NoAutoUpdate'; Expect=0; Why='Enforced domain GPO beats the Kiosk GPO that sets 1 (the enforced-override conflict)' }
    @{ Computer='W11-01'; Setting='Deny_Write';   Expect=1; Why='W11-01 computer account is a member of G-Restricted-Devices, so the security-filtered USB GPO applies (positive case)' }
    @{ Computer='W11-02'; Setting='Deny_Write';   Expect='absent'; Why='USB GPO is security-filtered to G-Restricted-Devices; the computer is not a member (computer objects, not users, are filtered)' }
  )

  # Fault injection catalog. Each fault has an inject and a revert step; DetectedBy names the VeloDesk card/area that should notice it.
  Faults = @(
    @{ Id='F01'; Title='DNS server service stopped on DC1 (client should fall back to DC2)'; Target='DC1';  DetectedBy='dns' }
    @{ Id='F02'; Title='Client points to a wrong DNS server';                                  Target='W11-01'; DetectedBy='dns' }
    @{ Id='F03'; Title='Client network adapter disconnected (cable cut)';                      Target='W11-01'; DetectedBy='network' }
    @{ Id='F04'; Title='DHCP service stopped: new lease fails, client falls to APIPA';         Target='SRV-INFRA'; DetectedBy='network' }
    @{ Id='F05'; Title='Client clock skewed by +10 minutes (Kerberos failure)';                Target='W11-01'; DetectedBy='none' }
    @{ Id='F06'; Title='User account locked out';                                              Target='DC1';  DetectedBy='identity' }
    @{ Id='F07'; Title='User password expired';                                                Target='DC1';  DetectedBy='identity' }
    @{ Id='F08'; Title='Computer account disabled (secure channel broken)';                    Target='DC1';  DetectedBy='identity' }
    @{ Id='F09'; Title='Print Spooler stopped on a client';                                    Target='W11-01'; DetectedBy='printer' }
    @{ Id='F10'; Title='Stuck print job in the server queue';                                  Target='SRV-INFRA'; DetectedBy='printer' }
    @{ Id='F11'; Title='Client system disk filled to leave little free space';                 Target='W11-01'; DetectedBy='disk' }
    @{ Id='F12'; Title='GPO unlinked from its OU';                                             Target='DC1';  DetectedBy='none' }
    @{ Id='F13'; Title='AD replication blocked between DC1 and DC2 (firewall rule)';           Target='DC2';  DetectedBy='none' }
    @{ Id='F14'; Title='Windows Update service stopped and disabled on a client';              Target='W11-02'; DetectedBy='update' }
  )
}
