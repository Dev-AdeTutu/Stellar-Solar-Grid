//! Admin-configurable payment plans (#1380).
use solar_grid::{ContractError, PaymentPlan, SolarGridContract, SolarGridContractClient};
use soroban_sdk::{testutils::Address as _, token, Address, Env, String};

fn setup() -> (Env, SolarGridContractClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_address = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let contract_id = env.register(SolarGridContract, (&admin, &token_address));
    let client = SolarGridContractClient::new(&env, &contract_id);
    (env, client, token_address)
}

#[test]
fn add_update_and_delete_plans_in_insertion_order() {
    let (env, client, _) = setup();
    let three_day = String::from_str(&env, "3-day");
    let fortnight = String::from_str(&env, "Fortnightly");

    client.upsert_plan(&7, &three_day, &51_840, &0, &3_000_000);
    client.upsert_plan(&2, &fortnight, &241_920, &0, &12_000_000);
    let plans = client.get_plans();
    assert_eq!(plans.len(), 2);
    assert_eq!(plans.get(0).unwrap().plan_id, 7);
    assert_eq!(plans.get(1).unwrap().plan_id, 2);

    // Update keeps the original position.
    client.upsert_plan(&7, &three_day, &51_840, &0, &2_500_000);
    let plans = client.get_plans();
    assert_eq!(plans.len(), 2);
    assert_eq!(plans.get(0).unwrap().price_stroops, 2_500_000);

    client.delete_plan(&7);
    let plans = client.get_plans();
    assert_eq!(plans.len(), 1);
    assert_eq!(plans.get(0).unwrap().plan_id, 2);
    assert_eq!(client.try_get_plan(&7), Err(Ok(ContractError::PlanNotFound)));
    assert_eq!(client.try_delete_plan(&7), Err(Ok(ContractError::PlanNotFound)));
}

#[test]
fn invalid_plan_config_rejected() {
    let (env, client, _) = setup();
    let name = String::from_str(&env, "bad");
    assert_eq!(
        client.try_upsert_plan(&1, &name, &100, &0, &0),
        Err(Ok(ContractError::InvalidPlanConfig))
    );
    assert_eq!(
        client.try_upsert_plan(&1, &String::from_str(&env, ""), &100, &0, &10),
        Err(Ok(ContractError::InvalidPlanConfig))
    );
}

#[test]
fn make_payment_for_plan_charges_price_and_sets_custom_plan() {
    let (env, client, token_address) = setup();
    let token_admin = token::StellarAssetClient::new(&env, &token_address);
    let owner = Address::generate(&env);
    let meter_id = String::from_str(&env, "PLAN_METER");
    client.allowlist_add(&owner);
    client.register_meter(&meter_id, &owner);
    token_admin.mint(&owner, &10_000_000_i128);

    assert_eq!(
        client.try_make_payment_for_plan(&meter_id, &owner, &99, &None),
        Err(Ok(ContractError::PlanNotFound))
    );

    client.upsert_plan(&3, &String::from_str(&env, "3-day"), &51_840, &0, &3_000_000);
    client.make_payment_for_plan(&meter_id, &owner, &3, &None);

    assert_eq!(client.get_meter_balance(&meter_id), 3_000_000);
    let meter = client.get_meter(&meter_id);
    assert_eq!(meter.plan, PaymentPlan::Custom(3));
    assert_eq!(meter.expires_at, 51_840 * 5);
}
