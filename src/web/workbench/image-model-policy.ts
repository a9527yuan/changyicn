export const PRIMARY_IMAGE_MODEL = "gpt-image-2";

export function resolveImageModelPolicy(models: string[]) {
  return {
    ready: models.includes(PRIMARY_IMAGE_MODEL),
    primary: PRIMARY_IMAGE_MODEL,
  };
}
