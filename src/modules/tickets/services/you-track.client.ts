import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import type { IEnv } from '../../../config/env.schema.js';
import type { INewIssue } from '../interfaces/new-issue.interface.js';
import type { IProjectInfo } from '../interfaces/project-info.interface.js';

/**
 * Status of an answer about something that does not exist
 *
 * @type {number}
 */
const NOT_FOUND = 404;

/**
 * Tags the token sees, as YouTrack sends them
 */
const tagsSchema = z.array(z.looseObject({ id: z.string(), name: z.string() }));

/**
 * Projects the token sees, as YouTrack sends them
 */
const projectsSchema = z.array(z.looseObject({ id: z.string(), shortName: z.string() }));

/**
 * Custom fields of the whole YouTrack with their types, as it sends them. The type of a field is the same in every
 * project, and a member of a project team may read this list, while the fields of a project are shown to its
 * administrators only
 */
const customFieldsSchema = z.array(z.looseObject({ name: z.string(), fieldType: z.looseObject({ id: z.string() }) }));

/**
 * Custom fields with the values of their bundles in every project, as YouTrack sends them
 */
const fieldValuesSchema = z.array(
  z.looseObject({
    name: z.string(),
    instances: z
      .array(z.looseObject({ bundle: z.looseObject({ values: z.array(z.looseObject({ name: z.string() })).optional() }).nullish() }))
      .optional()
  })
);

/**
 * Issues found by a search, as YouTrack sends them
 */
const issuesSchema = z.array(z.looseObject({ idReadable: z.string() }));

/**
 * A created issue, as YouTrack sends it
 */
const createdIssueSchema = z.looseObject({ idReadable: z.string() });

/**
 * Type of an issue's custom field in a request, by the type of the project's field; a string field takes its value
 * as it is, the others take `{ name }`
 *
 * @type {Readonly<Record<string, string>>}
 */
const ISSUE_FIELD_TYPES: Readonly<Record<string, string>> = {
  string: 'SimpleIssueCustomField',
  'state[1]': 'StateIssueCustomField',
  'enum[1]': 'SingleEnumIssueCustomField',
  'ownedField[1]': 'SingleOwnedIssueCustomField',
  'version[1]': 'SingleVersionIssueCustomField',
  'build[1]': 'SingleBuildIssueCustomField'
};

/**
 * The REST API of YouTrack. Every write to the tracker goes through here, made by the watcher from a checked answer of
 * the agent: the agent itself has no tool of YouTrack
 */
@Injectable()
export class YouTrackClient {
  /**
   * Projects already looked up, by short name
   *
   * @var {Map<string, Promise<IProjectInfo>>}
   */
  private readonly projects = new Map<string, Promise<IProjectInfo>>();

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * The first ticket a search of a project finds
   *
   * @param {string} project Short name
   * @param {string} query Rest of the search after the project, in the query language of YouTrack
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<string | undefined>} Readable id
   */
  async findFirst(project: string, query: string): Promise<string | undefined> {
    const search = new URLSearchParams({ query: `project: {${project}} ${query}`, fields: 'idReadable', $top: '1' });
    const issues = issuesSchema.parse(await this.request(`/api/issues?${search.toString()}`, { method: 'GET' }));

    return issues[0]?.idReadable;
  }

  /**
   * Open a ticket
   *
   * @param {INewIssue} issue
   *
   * @throws {Error} When the project or a field is not found, or YouTrack refuses or does not answer
   *
   * @returns {Promise<string>} Readable id
   */
  async createIssue(issue: INewIssue): Promise<string> {
    const project = await this.findProject(issue.project);
    const customFields = Object.entries(issue.fields).map(([name, value]) => this.customFieldOf(project, name, value));
    const created = createdIssueSchema.parse(
      await this.request('/api/issues?fields=idReadable', {
        method: 'POST',
        body: JSON.stringify({
          project: { id: project.id },
          summary: issue.summary,
          description: issue.description,
          customFields,
          tags: issue.tagIds.map(id => ({ id }))
        })
      })
    );

    return created.idReadable;
  }

  /**
   * A project with the types of its fields; looked up once
   *
   * @param {string} shortName
   *
   * @throws {Error} When the token sees no such project
   *
   * @returns {Promise<IProjectInfo>}
   */
  async findProject(shortName: string): Promise<IProjectInfo> {
    let project = this.projects.get(shortName);

    if (!project) {
      project = this.lookUpProject(shortName);
      this.projects.set(shortName, project);
      project.catch(() => this.projects.delete(shortName));
    }

    return project;
  }

  /**
   * Add a comment to a ticket
   *
   * @param {string} ticketId Readable id, `PROJECT-123`
   * @param {string} text Markdown
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<void>}
   */
  async createComment(ticketId: string, text: string): Promise<void> {
    await this.request(`/api/issues/${encodeURIComponent(ticketId)}/comments?fields=id`, {
      method: 'POST',
      body: JSON.stringify({ text })
    });
  }

  /**
   * Set the stage field of a ticket
   *
   * @param {string} projectShortName Project of the ticket: it gives the type of the field
   * @param {string} ticketId Readable id
   * @param {string} field Name of the field
   * @param {string} value Name of the value
   *
   * @throws {Error} When the field is missing, or YouTrack refuses or does not answer
   *
   * @returns {Promise<void>}
   */
  async updateStage(projectShortName: string, ticketId: string, field: string, value: string): Promise<void> {
    const project = await this.findProject(projectShortName);

    await this.request(`/api/issues/${encodeURIComponent(ticketId)}?fields=id`, {
      method: 'POST',
      body: JSON.stringify({ customFields: [this.customFieldOf(project, field, value)] })
    });
  }

  /**
   * Add a tag to a ticket
   *
   * @param {string} ticketId Readable id
   * @param {string} tagId Database id of the tag
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<void>}
   */
  async addTag(ticketId: string, tagId: string): Promise<void> {
    await this.request(`/api/issues/${encodeURIComponent(ticketId)}/tags?fields=id`, {
      method: 'POST',
      body: JSON.stringify({ id: tagId })
    });
  }

  /**
   * Remove a tag from a ticket; a tag the ticket lacks is not an error
   *
   * @param {string} ticketId Readable id
   * @param {string} tagId Database id of the tag
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<void>}
   */
  async removeTag(ticketId: string, tagId: string): Promise<void> {
    await this.request(`/api/issues/${encodeURIComponent(ticketId)}/tags/${encodeURIComponent(tagId)}`, { method: 'DELETE' }, true);
  }

  /**
   * Values of a field of the whole YouTrack, by the name of the field
   *
   * @param {string} field
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<Set<string>>} Names of the values; empty when the field has no bundle of values
   */
  async findFieldValues(field: string): Promise<Set<string>> {
    const search = new URLSearchParams({ fields: 'name,instances(bundle(values(name)))', $top: '1000' });
    const fields = fieldValuesSchema.parse(
      await this.request(`/api/admin/customFieldSettings/customFields?${search.toString()}`, { method: 'GET' })
    );
    const values = fields
      .filter(candidate => candidate.name === field)
      .flatMap(candidate => candidate.instances ?? [])
      .flatMap(instance => instance.bundle?.values ?? [])
      .map(value => value.name);

    return new Set(values);
  }

  /**
   * Ids of the tags the token can see
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<Set<string>>}
   */
  async findTagIds(): Promise<Set<string>> {
    const tags = tagsSchema.parse(await this.request('/api/tags?fields=id,name&$top=1000', { method: 'GET' }));

    return new Set(tags.map(tag => tag.id));
  }

  /**
   * Link to a ticket for a person
   *
   * @param {string} ticketId
   *
   * @returns {string}
   */
  linkOf(ticketId: string): string {
    return `${this.configService.get('YOUTRACK_URL', { infer: true }) ?? ''}/issue/${ticketId}`;
  }

  /**
   * A custom field of an issue in a request; a string field takes its value as it is, the others take `{ name }`
   *
   * @param {IProjectInfo} project
   * @param {string} name
   * @param {string} value
   *
   * @throws {Error} When the field is missing or of a type the watcher cannot set
   *
   * @returns {Readonly<Record<string, unknown>>}
   */
  private customFieldOf(project: IProjectInfo, name: string, value: string): Readonly<Record<string, unknown>> {
    const fieldType = project.fieldTypes.get(name);
    const $type = fieldType ? ISSUE_FIELD_TYPES[fieldType] : undefined;

    if (!$type) {
      throw new Error(`The field ${name} is missing in YouTrack or of a type the watcher cannot set (${fieldType ?? 'none'})`);
    }

    return { name, $type, value: fieldType === 'string' ? value : { name: value } };
  }

  /**
   * Look a project up by its short name
   *
   * @param {string} shortName
   *
   * @throws {Error}
   *
   * @returns {Promise<IProjectInfo>}
   */
  private async lookUpProject(shortName: string): Promise<IProjectInfo> {
    const [projects, fields] = await Promise.all([
      this.request('/api/admin/projects?fields=id,shortName&$top=1000', { method: 'GET' }).then(body => projectsSchema.parse(body)),
      this.request('/api/admin/customFieldSettings/customFields?fields=name,fieldType(id)&$top=1000', { method: 'GET' }).then(body =>
        customFieldsSchema.parse(body)
      )
    ]);
    const project = projects.find(candidate => candidate.shortName === shortName);

    if (!project) {
      throw new Error(`The token sees no YouTrack project ${shortName}`);
    }

    return { id: project.id, fieldTypes: new Map(fields.map(field => [field.name, field.fieldType.id])) };
  }

  /**
   * One request with the token and a timeout
   *
   * @param {string} path
   * @param {RequestInit} init
   * @param {boolean} notFoundIsEmpty Whether `404` means there is nothing to change, as for a tag the ticket lacks
   *
   * @throws {Error}
   *
   * @returns {Promise<unknown>} Nothing for an empty body
   */
  private async request(path: string, init: RequestInit, notFoundIsEmpty = false): Promise<unknown> {
    const baseURL = this.configService.get('YOUTRACK_URL', { infer: true });
    const token = this.configService.get('YOUTRACK_TOKEN', { infer: true });

    if (!baseURL || !token) {
      throw new Error('YOUTRACK_URL and YOUTRACK_TOKEN are not set');
    }

    const response = await fetch(`${baseURL}${path}`, {
      ...init,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(this.configService.get('HTTP_TIMEOUT_MS', { infer: true }))
    });

    if (notFoundIsEmpty && response.status === NOT_FOUND) {
      return undefined;
    }

    if (!response.ok) {
      throw new Error(`YouTrack answered ${response.status} to ${init.method ?? 'GET'} ${path.split('?')[0]}`);
    }

    const text = await response.text();

    return text ? (JSON.parse(text) as unknown) : undefined;
  }
}
