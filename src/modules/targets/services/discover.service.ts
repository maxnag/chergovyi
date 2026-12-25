import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { withoutTrailingSlash } from '../../../common/helpers/url.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import type { IAddress } from '../schemas/address.schema.js';

/**
 * Lines of a command's output quoted in an error
 *
 * @type {number}
 */
const QUOTED_LINES = 5;

/**
 * An address found by a command, with the moment it was found
 */
interface IFoundAddress {
  /**
   * Base URL
   *
   * @var {string}
   */
  readonly url: string;

  /**
   * When it was found, in milliseconds since the epoch
   *
   * @var {number}
   */
  readonly foundAtMs: number;
}

/**
 * Turns the address settings of a target into base URLs: a ready URL as it is, a command's output by its pattern. A
 * found address is kept for `DISCOVERY_TTL_MS` or until the caller forgets it after a failed request
 */
@Injectable()
export class DiscoverService {
  /**
   * Found addresses by the key of their settings
   *
   * @var {Map<string, IFoundAddress>}
   */
  private readonly found = new Map<string, IFoundAddress>();

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Base URL of an address, without a trailing slash
   *
   * @param {IAddress} address
   * @param {string} cwd Repository of the target, where a command runs
   *
   * @throws {Error} When the command fails or its output does not match the pattern
   *
   * @returns {Promise<string>}
   */
  async resolve(address: IAddress, cwd: string): Promise<string> {
    if ('url' in address) {
      return withoutTrailingSlash(address.url);
    }

    const key = this.keyOf(address, cwd);
    const cached = this.found.get(key);

    if (cached && Date.now() - cached.foundAtMs < this.configService.get('DISCOVERY_TTL_MS', { infer: true })) {
      return cached.url;
    }

    const url = await this.discover(address, cwd);

    this.found.set(key, { url, foundAtMs: Date.now() });

    return url;
  }

  /**
   * Forget a found address: the next call asks the command again
   *
   * @param {IAddress} address
   * @param {string} cwd
   *
   * @returns {void}
   */
  forget(address: IAddress, cwd: string): void {
    if ('command' in address) {
      this.found.delete(this.keyOf(address, cwd));
    }
  }

  /**
   * Run the command and take `host:port` from its output
   *
   * @param {Extract<IAddress, { command: string[] }>} address
   * @param {string} cwd
   *
   * @throws {Error}
   *
   * @returns {Promise<string>}
   */
  private async discover(address: Extract<IAddress, { command: string[] }>, cwd: string): Promise<string> {
    const result = await runCommand({
      argv: address.command,
      cwd,
      timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true })
    });
    const command = address.command.join(' ');

    if (result.code !== 0) {
      const ending = result.timedOut ? 'a timeout' : `code ${result.code}`;

      throw new Error(`\`${command}\` ended with ${ending}`);
    }

    const hostPort = new RegExp(address.pattern, 'm').exec(result.stdout)?.[1];

    if (!hostPort) {
      const head = result.stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .slice(0, QUOTED_LINES)
        .join(' | ');

      throw new Error(`\`${command}\` gave no address: ${head || 'it printed nothing'}`);
    }

    return `${address.scheme}://${hostPort}`;
  }

  /**
   * Key of an address in the cache
   *
   * @param {Extract<IAddress, { command: string[] }>} address
   * @param {string} cwd
   *
   * @returns {string}
   */
  private keyOf(address: Extract<IAddress, { command: string[] }>, cwd: string): string {
    return JSON.stringify([cwd, address.command, address.pattern]);
  }
}
