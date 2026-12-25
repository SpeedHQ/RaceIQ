/** Points every `@/paraglide/*` and relative `paraglide/*` import at one generated output directory. */
export const paraglideAlias = (directory: string) => ({
  find: /^(?:@|\.{1,2}(?:\/\.\.)*)\/paraglide\/(.+)$/,
  replacement: `${directory.replaceAll("\\", "/")}/$1`,
});
