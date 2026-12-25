import { type ScreenConfigurator } from '@novastar/screen';
import { getCabinetPosition } from '@novastar/screen';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';
import type { CabinetInfo, NovastarOptions } from '/@common/helpers';
import { NovastarSelector } from '/@common/helpers';

export interface NovastarLoaderEvents extends RunnableEvents {
  cabinet: (info: CabinetInfo) => void;
}

export default class NovastarLoader extends Runnable<
  NovastarOptions,
  NovastarLoaderEvents,
  CabinetInfo[]
> {
  constructor(readonly controller: ScreenConfigurator) {
    super();
  }

  protected async runImpl({ selectors }: NovastarOptions): Promise<CabinetInfo[]> {
    const result: CabinetInfo[] = [];
    const needStatus =
      selectors.has(NovastarSelector.Voltage) || selectors.has(NovastarSelector.Temperature);
    for (const [screenIndex, screen] of this.controller.screens.entries()) {
      if (this.isCanceled) break;
      const status = needStatus ? this.controller.ReadHWStatus(screenIndex) : undefined;
      const fpga = selectors.has(NovastarSelector.FPGA_Version)
        ? this.controller.ReadReceivingCardFPGARemarks(screenIndex)
        : undefined;
      const mcu = selectors.has(NovastarSelector.MCU_Version)
        ? this.controller.ReadReceivingCardMCURemarks(screenIndex)
        : undefined;
      for (const { SenderIndex, PortIndex, ScanIndex } of this.controller.GetScreenAllPort(
        screenIndex,
        true,
      )) {
        if (this.isCanceled) return result;
        const position = getCabinetPosition(screen, SenderIndex, PortIndex, ScanIndex);
        if (!position) throw new Error('Unknown position');
        const info: CabinetInfo = { ...position, screen: screenIndex };
        // A request already on the wire can finish after the operator stops the poll.
        if (status) info.status = (await status.next()).value;
        if (this.isCanceled) return result;
        if (fpga) info.fpgaVersion = (await fpga.next()).value;
        if (this.isCanceled) return result;
        if (mcu) info.mcuVersion = (await mcu.next()).value;
        if (this.isCanceled) return result;
        result.push(info);
        this.emit('cabinet', info);
      }
    }
    return result;
  }
}
