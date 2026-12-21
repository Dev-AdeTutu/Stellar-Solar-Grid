use solar_grid::{ContractError, PaymentPlan, SolarGridContract, SolarGridContractClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, Env, String, Symbol, TryFromVal, Val,
};

fn setup() -> (Env, SolarGridContractClient<'static>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_address = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let contract_id = env.register(SolarGridContract, (&admin, &token_address));
    let client = SolarGridContractClient::new(&env, &contract_id);
    (env, client, admin, token_address)
}

#[test]
fn pause_blocks_payment_registration_and_usage_updates() {
    let (env, client, _admin, token_address) = setup();
    let token_admin = token::StellarAssetClient::new(&env, &token_address);
    let oracle = Address::generate(&env);
    client.set_oracle(&oracle);

    let owner = Address::generate(&env);
    let meter_id = String::from_str(&env, "PAUSE_MAIN");
    client.allowlist_add(&owner);
    client.register_meter(&meter_id, &owner);
    token_admin.mint(&owner, &2_000_i128);
    client.make_payment(&meter_id, &owner, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);

    client.pause();
    assert!(client.is_paused());

    assert_eq!(
        client.try_make_payment(&meter_id, &owner, &100_i128, &PaymentPlan::Daily, &None, &0u64),
        Err(Ok(ContractError::ContractPaused))
    );

    let new_meter_id = String::from_str(&env, "PAUSE_REGISTER");
    assert_eq!(
        client.try_register_meter(&new_meter_id, &owner),
        Err(Ok(ContractError::ContractPaused))
    );

    // #1381: usage writes are halted too, while reads stay available.
    assert_eq!(
        client.try_update_usage(&meter_id, &1_u64, &10_i128),
        Err(Ok(ContractError::ContractPaused))
    );
    let mut batch = soroban_sdk::Vec::new(&env);
    batch.push_back((meter_id.clone(), 1_u64, 10_i128));
    assert_eq!(
        client.try_batch_update_usage(&batch),
        Err(Ok(ContractError::ContractPaused))
    );
    assert_eq!(client.get_meter_balance(&meter_id), 1_000_i128);
    assert!(has_event_topic(&env, Symbol::new(&env, "contract_paused")));

    client.unpause();
    assert!(has_event_topic(&env, Symbol::new(&env, "contract_unpaused")));
    assert_eq!(client.try_unpause(), Err(Ok(ContractError::NotPaused)));
    client.update_usage(&meter_id, &1_u64, &10_i128);
    assert_eq!(client.get_meter_balance(&meter_id), 990_i128);
}

#[test]
fn pause_expires_at_48_hours_and_allows_payments_again() {
    let (env, client, _admin, token_address) = setup();
    let token_admin = token::StellarAssetClient::new(&env, &token_address);
    let owner = Address::generate(&env);
    let meter_id = String::from_str(&env, "PAUSE_EXPIRY");
    client.allowlist_add(&owner);
    client.register_meter(&meter_id, &owner);
    token_admin.mint(&owner, &1_000_i128);

    env.ledger().with_mut(|li| li.timestamp = 10);
    client.pause();
    assert!(client.is_paused());

    env.ledger().with_mut(|li| li.timestamp = 10 + 48 * 60 * 60);
    assert!(!client.is_paused());

    // The automatic expiry is equivalent to an explicit unpause.
    client.make_payment(&meter_id, &owner, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
}

#[test]
fn canonical_pause_aliases_emit_transition_events_and_keep_reads_available() {
    let (env, client, _admin, _token_address) = setup();
    client.pause_contract();
    assert!(client.is_paused());
    assert!(has_event_topic(&env, Symbol::new(&env, "ContractPaused")));
    client.unpause_contract();
    assert!(!client.is_paused());
    assert!(has_event_topic(&env, Symbol::new(&env, "ContractUnpaused")));
}

fn has_event_topic(env: &Env, expected: Symbol) -> bool {
    env.events().all().events().iter().any(|event| {
        let soroban_sdk::xdr::ContractEventBody::V0(v0) = &event.body;
        v0.topics.iter().any(|topic| {
            Val::try_from_val(env, topic)
                .ok()
                .and_then(|value| Symbol::try_from_val(env, &value).ok())
                == Some(expected.clone())
        })
    })
}
