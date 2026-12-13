import base from './eslint/base.mjs';
import nestjs from './eslint/nestjs.mjs';
import vitest from './eslint/vitest.mjs';

export default [...base({ rootDir: import.meta.dirname }), ...nestjs(), ...vitest()];
