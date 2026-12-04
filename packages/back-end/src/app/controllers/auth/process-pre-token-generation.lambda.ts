import { User } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
import { Handler } from 'aws-lambda';
import { PreTokenGenerationTriggerEvent } from 'aws-lambda/trigger/cognito-user-pool-trigger/pre-token-generation';
import { UserService } from '../../services/easy-genomics/user-service';

const userService = new UserService();

/**
 * This auth lambda function is triggered by the Cognito Pre-Token Generation Event:
 * https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html
 *
 * @param event
 */
export const handler: Handler = async (
  event: PreTokenGenerationTriggerEvent,
): Promise<PreTokenGenerationTriggerEvent> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));

  const user: User | undefined = (await userService.queryByEmail(event.request.userAttributes.email)).shift();
  if (user && process.env.SYSTEM_ADMIN_EMAIL === event.request.userAttributes.email) {
    // System admin powers come from the Cognito group, so their token never carries organization access
    event.response = {
      claimsOverrideDetails: {
        claimsToAddOrOverride: {
          ['UserId']: user.UserId,
          ['PreferredName']: user.PreferredName || '',
          ['FirstName']: user.FirstName || '',
          ['LastName']: user.LastName || '',
          ['Status']: user.Status,
        },
      },
    };
  } else if (user) {
    event.response = {
      claimsOverrideDetails: {
        claimsToAddOrOverride: {
          ['UserId']: user.UserId,
          ['PreferredName']: user.PreferredName || '',
          ['FirstName']: user.FirstName || '',
          ['LastName']: user.LastName || '',
          ['Status']: user.Status,
          ['DefaultOrganization']: user.DefaultOrganization || '', // User last accessed Organization
          ['DefaultLaboratory']: user.DefaultLaboratory || '', // User last accessed Laboratory
          ['OrganizationAccess']: JSON.stringify(user.OrganizationAccess),
          ['SampleIdSplitPattern']: user.SampleIdSplitPattern || '',
          ['AnalyticsConsent']: user.AnalyticsConsent || 'unset',
        },
      },
    };
  }

  return event;
};
