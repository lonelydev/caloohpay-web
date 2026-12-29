/**
 * @jest-environment node
 */
// The client runs in route handlers on the server, so test it with axios's Node build.
//
// These tests pin how PagerDutyClient uses axios: base URL, headers, timeout, query
// serialization and JSON parsing. Only the transport is replaced (a custom adapter);
// axios's own config merging, URL building and response transforms still run. The route
// tests mock this whole module, so without this file an axios upgrade runs no axios code.
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { PagerDutyClient } from '@/lib/api/pagerduty';

type Reply = { status?: number; body: unknown };

describe('PagerDutyClient', () => {
  const originalAdapter = axios.defaults.adapter;
  const originalTimeout = process.env.NEXT_PUBLIC_API_TIMEOUT;
  let requests: InternalAxiosRequestConfig[];
  let replies: Reply[];

  const adapter: AxiosAdapter = async (config) => {
    requests.push(config);
    const reply = replies.shift() ?? { body: {} };
    return {
      // A JSON string, so axios's own transformResponse has to parse it
      data: JSON.stringify(reply.body),
      status: reply.status ?? 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      config,
    };
  };

  // The URL axios would send, built by axios from baseURL, url and params
  const sentUrl = (index = 0): URL => new URL(axios.getUri(requests[index]));

  beforeEach(() => {
    requests = [];
    replies = [];
    delete process.env.NEXT_PUBLIC_API_TIMEOUT;
    // axios.create() copies the defaults, so this must be set before each client is built
    axios.defaults.adapter = adapter;
  });

  afterAll(() => {
    axios.defaults.adapter = originalAdapter;
    process.env.NEXT_PUBLIC_API_TIMEOUT = originalTimeout;
  });

  describe('given an OAuth token', () => {
    it('should call the PagerDuty v2 API with a Bearer header and JSON content type', async () => {
      // Arrange
      replies.push({ body: { schedule: { id: 'P123' } } });
      const client = new PagerDutyClient('test-token', 'oauth');

      // Act
      await client.getSchedule('P123', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z');

      // Assert
      const { headers } = requests[0];
      expect(headers.get('Authorization')).toBe('Bearer test-token');
      expect(headers.get('Accept')).toBe('application/vnd.pagerduty+json;version=2');
      expect(headers.get('Content-Type')).toBe('application/json');
    });
  });

  describe('given an API token', () => {
    it('should send the Token token= header', async () => {
      replies.push({ body: { schedules: [] } });
      const client = new PagerDutyClient('test-token', 'api-token');

      await client.listSchedules();

      expect(requests[0].headers.get('Authorization')).toBe('Token token=test-token');
    });
  });

  describe('getSchedule', () => {
    it('should request the schedule path with since, until and overflow, and parse the JSON body', async () => {
      replies.push({ body: { schedule: { id: 'P123', name: 'Primary' } } });
      const client = new PagerDutyClient('test-token');

      const schedule = await client.getSchedule(
        'P123',
        '2026-01-01T00:00:00Z',
        '2026-02-01T00:00:00Z',
        'Europe/London'
      );

      const url = sentUrl();
      expect(url.origin + url.pathname).toBe('https://api.pagerduty.com/schedules/P123');
      expect(url.searchParams.get('since')).toBe('2026-01-01T00:00:00Z');
      expect(url.searchParams.get('until')).toBe('2026-02-01T00:00:00Z');
      expect(url.searchParams.get('overflow')).toBe('false');
      expect(url.searchParams.get('time_zone')).toBe('Europe/London');
      expect(schedule).toEqual({ id: 'P123', name: 'Primary' });
    });

    it('should leave time_zone out when no timezone is given', async () => {
      replies.push({ body: { schedule: { id: 'P123' } } });
      const client = new PagerDutyClient('test-token');

      await client.getSchedule('P123', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z');

      expect(sentUrl().searchParams.has('time_zone')).toBe(false);
    });

    it('should throw when the response has no schedule', async () => {
      replies.push({ body: {} });
      const client = new PagerDutyClient('test-token');

      await expect(
        client.getSchedule('P123', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z')
      ).rejects.toThrow('Invalid API response: Missing schedule data');
    });
  });

  describe('getOnCalls', () => {
    it('should send schedule_ids in the PagerDuty array form and follow pagination', async () => {
      replies.push({ body: { oncalls: [{ start: 'a' }], more: true } });
      replies.push({ body: { oncalls: [{ start: 'b' }], more: false } });
      const client = new PagerDutyClient('test-token');

      const oncalls = await client.getOnCalls(
        'P123',
        '2026-01-01T00:00:00.000Z',
        '2026-01-10T00:00:00.000Z'
      );

      // PagerDuty reads repeated `schedule_ids[]` keys; a serializer change would drop the filter
      expect(sentUrl(0).searchParams.getAll('schedule_ids[]')).toEqual(['P123']);
      expect(sentUrl(0).searchParams.get('offset')).toBe('0');
      expect(sentUrl(1).searchParams.get('offset')).toBe('100');
      expect(oncalls).toEqual([{ start: 'a' }, { start: 'b' }]);
    });
  });

  describe('timeout', () => {
    it('should default to 30 seconds', async () => {
      replies.push({ body: { schedules: [] } });

      await new PagerDutyClient('test-token').listSchedules();

      expect(requests[0].timeout).toBe(30000);
    });

    it('should use NEXT_PUBLIC_API_TIMEOUT when it is set', async () => {
      process.env.NEXT_PUBLIC_API_TIMEOUT = '5000';
      replies.push({ body: { schedules: [] } });

      await new PagerDutyClient('test-token').listSchedules();

      expect(requests[0].timeout).toBe(5000);
    });
  });

  describe('validateToken', () => {
    it('should return true when /abilities answers 200', async () => {
      replies.push({ body: { abilities: [] } });

      await expect(new PagerDutyClient('test-token').validateToken()).resolves.toBe(true);
      expect(sentUrl().pathname).toBe('/abilities');
    });
  });
});
