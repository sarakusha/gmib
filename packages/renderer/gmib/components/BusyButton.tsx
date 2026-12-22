import { Box, CircularProgress, IconButton, Tooltip } from '@mui/material';
import React from 'react';

export type BusyButtonProps = {
  title?: string;
  isBusy?: boolean;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  icon: React.ReactNode;
  disabled?: boolean;
  pressed?: boolean;
  className?: string;
};

const BusyButton: React.FC<BusyButtonProps> = ({
  title = '',
  onClick,
  disabled,
  pressed,
  isBusy,
  icon,
  className,
}) => (
  <Tooltip title={title} enterDelay={1000}>
    <Box
      className={className}
      sx={{
        position: 'relative',
      }}
    >
      <IconButton
        color="inherit"
        size="large"
        onClick={onClick}
        disabled={disabled ?? isBusy}
        aria-label={title || undefined}
        aria-pressed={pressed}
        sx={
          pressed
            ? { bgcolor: 'action.selected', boxShadow: 'inset 0 0 0 2px currentColor' }
            : undefined
        }
      >
        {icon}
      </IconButton>
      {isBusy && (
        <CircularProgress
          size={48}
          sx={{
            position: 'absolute',
            pointerEvents: 'none',
            top: 0,
            left: 0,
            zIndex: 1,
            color: 'secondary.light',
          }}
        />
      )}
    </Box>
  </Tooltip>
);

export default BusyButton;
