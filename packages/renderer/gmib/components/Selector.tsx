import { Checkbox, InputAdornment, TextField } from '@mui/material';
import React, { memo, useRef } from 'react';

export type ModuleIndex = number | 'all';
export const validModuleIndex = (value: ModuleIndex, max: number): boolean =>
  value === 'all' || (Number.isInteger(value) && value >= 0 && value <= max);

export type Props = {
  label: string;
  groupName: string;
  value: ModuleIndex;
  onChange: (value: ModuleIndex) => void;
  max: number;
  className?: string;
};

const Selector: React.FC<Props> = ({ label, groupName, value, onChange, max, className }) => {
  const cached = useRef(0);
  const all = value === 'all';
  const invalid = !validModuleIndex(value, max);
  return (
    <div className={className}>
      <TextField
        variant="standard"
        fullWidth
        value={all ? groupName : Number.isNaN(value) ? '' : value}
        error={invalid}
        helperText={invalid ? `От 0 до ${max}` : undefined}
        label={label}
        type={all ? 'text' : 'number'}
        onChange={event => onChange(event.target.value === '' ? NaN : Number(event.target.value))}
        className={className}
        slotProps={{
          input: {
            readOnly: all,
            endAdornment: (
              <InputAdornment position="end">
                <Checkbox
                  checked={all}
                  slotProps={{ input: { 'aria-label': `${label}: ${groupName}` } }}
                  onChange={event => {
                    if (!all) cached.current = value;
                    onChange(event.target.checked ? 'all' : cached.current);
                  }}
                />
              </InputAdornment>
            ),
            inputProps: { max, min: 0 },
          },
        }}
      />
    </div>
  );
};

export default memo(Selector);
