import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import HelpOutlinedIcon from '@mui/icons-material/HelpOutlined';
import { Box, IconButton, Popover, Stack, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import React, { useId, useState } from 'react';

import FilenameEllipsis from './FilenameEllipsis';

export function ConfigurationAction({
  label,
  expanded,
  disabled,
  onClick,
  children,
}: React.PropsWithChildren<{
  label: string;
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
}>) {
  return (
    <Tooltip title={label} enterDelay={400} describeChild>
      <span>
        <IconButton
          aria-label={label}
          aria-expanded={expanded}
          disabled={disabled}
          color={expanded ? 'primary' : 'default'}
          sx={{ ...(expanded && { bgcolor: 'action.selected' }) }}
          onClick={onClick}
          size="small"
        >
          {children}
        </IconButton>
      </span>
    </Tooltip>
  );
}

export function ConfigurationHelp({ label, children }: React.PropsWithChildren<{ label: string }>) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const id = useId();
  return (
    <>
      <IconButton
        size="small"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-controls={anchor ? id : undefined}
        onClick={event => setAnchor(event.currentTarget)}
      >
        <HelpOutlinedIcon fontSize="small" />
      </IconButton>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { id, role: 'dialog', 'aria-label': label } }}
      >
        <Stack
          spacing={1}
          sx={{ p: 2, maxWidth: 360, typography: 'body2', '& p': { my: 0 }, '& p+p': { mt: 1 } }}
        >
          {children}
        </Stack>
      </Popover>
    </>
  );
}

export const ConfigurationSection: React.FC<
  React.PropsWithChildren<{
    title: string;
    help?: React.ReactNode;
    action?: React.ReactNode;
  }>
> = ({ title, help, action, children }) => {
  const headingId = useId();
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Stack
        direction="row"
        sx={{
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          columnGap: 1,
          minHeight: 44,
          px: 2,
          py: 0.5,
          bgcolor: theme => alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity),
        }}
      >
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
          <Typography
            id={headingId}
            component="h2"
            variant="h6"
            sx={{ fontWeight: 600, fontSize: 18 }}
          >
            {title}
          </Typography>
          {help && <ConfigurationHelp label={`Справка — ${title}`}>{help}</ConfigurationHelp>}
        </Stack>
        {action}
      </Stack>
      <Stack spacing={1.5} sx={{ px: 2, pt: 1.5 }}>
        {children}
      </Stack>
    </Box>
  );
};

export function ConfigurationFile({
  heading,
  label,
  filename,
  disabled,
  onClick,
  children,
}: React.PropsWithChildren<{
  heading?: string;
  label: string;
  filename: string;
  disabled: boolean;
  onClick: () => void;
}>) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      {heading && (
        <Typography component="h3" variant="subtitle1" sx={{ flexShrink: 0 }}>
          {heading}
        </Typography>
      )}
      <FilenameEllipsis
        filename={filename}
        placeholder={label}
        sx={{
          flexGrow: 1,
          ...(heading && { justifyContent: 'flex-end', color: 'text.secondary' }),
        }}
      />
      {children}
      <IconButton aria-label={label} onClick={onClick} disabled={disabled}>
        <FolderOpenIcon />
      </IconButton>
    </Stack>
  );
}
