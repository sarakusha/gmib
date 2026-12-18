import { Box } from '@mui/material';
import { useSnackbar } from 'notistack';
import React from 'react';

import { isRemoteSession } from '/@common/remote';
import ConnectionFeedback from '../../common/ConnectionFeedback';
import { useSelector } from '../store';

import Main from './Main';

// Dialogs can be rendered through a portal outside the inert content.
const blockInput = (event: React.SyntheticEvent) => {
  event.preventDefault();
  event.stopPropagation();
};

const App: React.FC = () => {
  const online = useSelector(state => state.current.remoteConnected);
  const blocked = isRemoteSession && !online;
  const { enqueueSnackbar } = useSnackbar();
  React.useEffect(() => {
    const handler = (event: Event) => {
      const { detail } = event as CustomEvent<{
        name?: string;
        status?: 'success' | 'error';
        message?: string;
      }>;
      if (!detail) return;
      enqueueSnackbar(detail.message ?? `Задание "${detail.name ?? ''}" выполнено`, {
        variant: detail.status === 'error' ? 'error' : 'success',
      });
    };
    window.addEventListener('player-scheduler', handler);
    return () => window.removeEventListener('player-scheduler', handler);
  }, [enqueueSnackbar]);
  return (
    <Box
      sx={{
        display: 'flex',
        width: 1,
        height: 1,
      }}
    >
      <Box
        inert={blocked}
        onClickCapture={blocked ? blockInput : undefined}
        onKeyDownCapture={blocked ? blockInput : undefined}
        onSubmitCapture={blocked ? blockInput : undefined}
        sx={{
          minWidth: 600,
          height: 1,
          width: 1,
        }}
      >
        <Main />
      </Box>
      {isRemoteSession && <ConnectionFeedback online={online} coverDialogs />}
    </Box>
  );
};

App.displayName = 'App';

export default App;
