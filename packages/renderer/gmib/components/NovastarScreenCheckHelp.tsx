import SelectAllIcon from '@mui/icons-material/SelectAll';
import SettingsEthernetIcon from '@mui/icons-material/SettingsEthernet';
import TouchAppOutlinedIcon from '@mui/icons-material/TouchAppOutlined';
import { Box, Stack } from '@mui/material';
import React from 'react';

function HelpBlock({
  icon,
  title,
  children,
}: React.PropsWithChildren<{ icon?: React.ReactNode; title: string }>) {
  return (
    <Box>
      <Stack
        component="strong"
        direction="row"
        spacing={0.75}
        sx={{ alignItems: 'center', mb: 0.25 }}
      >
        {icon}
        <span>{title}</span>
      </Stack>
      {children}
    </Box>
  );
}

export default function NovastarScreenCheckHelp({ groupAvailable }: { groupAvailable: boolean }) {
  return (
    <Stack spacing={1.5}>
      <HelpBlock title="Один кабинет">
        Выберите карту, затем подсветку, RGB или линии.
        <br />
        Каждый рисунок показывается 2 секунды.
        <br />
        Для остановки нажмите квадрат на панели.
      </HelpBlock>
      <HelpBlock title="Тест по клику на кабинет" icon={<TouchAppOutlinedIcon fontSize="small" />}>
        Включите режим и выберите тест.
        <br />
        Нажмите на карту для запуска.
        <br />
        Повторное нажатие остановит тест.
        <br />
        Нажатие на другую карту перенесёт тест на неё.
      </HelpBlock>
      {groupAvailable && (
        <>
          <HelpBlock title="Весь экран" icon={<SelectAllIcon fontSize="small" />}>
            Выберите карту нужного экрана.
            <br />
            Включите «Весь экран» и выберите тест.
            <br />
            Все карты на связи покажут общий рисунок.
          </HelpBlock>
          <HelpBlock
            title="Оба режима"
            icon={
              <>
                <SelectAllIcon fontSize="small" />
                <TouchAppOutlinedIcon fontSize="small" />
              </>
            }
          >
            Нажмите на карту, с которой начать обход.
            <br />
            GMIB проверит каждую карту на связи один раз.
            <br />
            Для остановки нажмите на активную карту.
          </HelpBlock>
        </>
      )}
      <HelpBlock title="Ошибки Ethernet" icon={<SettingsEthernetIcon fontSize="small" />}>
        Наведите на значок рядом с напряжением.
        <br />
        В скобках виден прирост с прошлого опроса.
        <br />
        Нет данных? Возможно, замер не запущен.
        <br />
        Для нового замера нажмите «Новый замер Ethernet» и подтвердите сброс счётчиков.
      </HelpBlock>
    </Stack>
  );
}
