/** Configuration bytes are carried in signed JSON so local and remote hosts receive the same file. */
export interface ClassicConfigurationFile {
  filename: string;
  content: string;
}

export interface ClassicConfigurationDevice {
  path: string;
  connectionId: string;
}

export const MAX_CLASSIC_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_CLASSIC_BASE64_LENGTH = 4 * Math.ceil(MAX_CLASSIC_FILE_BYTES / 3);
