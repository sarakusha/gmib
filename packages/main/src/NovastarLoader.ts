import { type ScreenConfigurator } from '@novastar/screen';
import { getCabinetPosition } from '@novastar/screen';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';
import type { CabinetInfo, NovastarOptions } from '/@common/helpers';
import { NovastarSelector } from '/@common/helpers';
import { classicCardKey } from '/@common/classicReceivingCard';
import { diagnosticCardModels, rememberCardModel } from './diagnosticCardModels';

export interface NovastarLoaderEvents extends RunnableEvents {
  cabinet: (info: CabinetInfo) => void;
}

export default class NovastarLoader extends Runnable<
  NovastarOptions,
  NovastarLoaderEvents,
  CabinetInfo[]
> {
  constructor(readonly controller: ScreenConfigurator & { configurationId?: string }) {
    super();
  }

  protected async runImpl({ selectors, onProgress }: NovastarOptions): Promise<CabinetInfo[]> {
    const result: CabinetInfo[] = [];
    const showModels = selectors.has(NovastarSelector.Model);
    const screens = this.controller.screens.map((_, index) =>
      this.controller.getScreenCabinets(index),
    );
    onProgress?.({
      layout: screens.flatMap((items, screen) =>
        items.map(item => ({ ...item, screen, card: item.receivingCard })),
      ),
    });
    const models = diagnosticCardModels(
      this.controller,
      JSON.stringify(screens),
      this.controller.configurationId,
    );
    const needStatus =
      selectors.has(NovastarSelector.Voltage) || selectors.has(NovastarSelector.Temperature);
    for (const [screenIndex, screen] of this.controller.screens.entries()) {
      if (this.isCanceled) break;
      const status =
        needStatus && !showModels ? this.controller.ReadHWStatus(screenIndex) : undefined;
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
        const target = { sender: SenderIndex, port: PortIndex, receivingCard: ScanIndex };
        const key = classicCardKey(target);
        onProgress?.({ current: key });
        // A request already on the wire can finish after the operator stops the poll.
        if (showModels) {
          const cached = models.get(key);
          const reading = await this.controller.diagnoseReceivingCard(target, { model: !cached });
          if (this.isCanceled) return result;
          info.status = reading.status.outcome === 'ok' ? reading.status.value : null;
          if (info.status)
            Object.assign(info, cached ?? rememberCardModel(models, key, reading.model));
        }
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
